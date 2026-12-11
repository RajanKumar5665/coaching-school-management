import {
  readCentral,
  withAllBranches,
  withDetachedCentralTransaction,
  withDetachedRoutedTransaction,
  withOperatorTransaction,
} from '../../database/transaction.js';
import { ERROR_CODES, PLAN_LIMIT_METRICS, ROLES, SUBSCRIPTION_STATUS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { subscriptionRepository } from './subscription.repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_PERIOD_DAYS = 7;
const DAYS_PER_BILLING_MONTH = 30;

export const listPlans = async ({ includeInactive = false } = {}, { actorId } = {}) =>
  withOperatorTransaction(async () => subscriptionRepository.listPlans({ includeInactive }), {
    actor: actorId ? `operator:${actorId}` : 'operator:system',
    reason: 'list subscription plans',
  });

export const createPlan = async (payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const plan = await subscriptionRepository.createPlan(payload);
      await recordAudit({
        actor: `operator:${actorId}`,
        action: 'SUBSCRIPTION_PLAN_CREATED',
        resourceType: 'subscription_plan',
        resourceId: plan.id,
        ipAddress,
        userAgent,
        metadata: { code: plan.code, monthlyPricePaise: plan.monthlyPricePaise },
      });
      return plan;
    },
    { actor: `operator:${actorId}`, reason: 'create subscription plan' },
  );

export const updatePlan = async (planId, payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const existing = await subscriptionRepository.findPlanById(planId);
      if (!existing) {
        throw new AppError('Subscription plan not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }
      const updated = await subscriptionRepository.updatePlan(planId, payload);
      await recordAudit({
        actor: `operator:${actorId}`,
        action: 'SUBSCRIPTION_PLAN_UPDATED',
        resourceType: 'subscription_plan',
        resourceId: planId,
        ipAddress,
        userAgent,
        metadata: payload,
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'update subscription plan' },
  );

// Called inside an existing operator transaction when provisioning an institute.
export const provisionInitialSubscription = async ({ instituteId, planId, isTrial = false, durationDays = 30 }) => {
  const plan = await subscriptionRepository.findPlanById(planId);
  if (!plan || !plan.isActive) {
    throw new AppError('Selected subscription plan is invalid or inactive.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }

  const now = new Date();
  const endsAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
  const trialEndsAt = isTrial ? new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000) : null;

  return {
    plan,
    subscription: await subscriptionRepository.createSubscription({
      instituteId,
      planId: plan.id,
      status: isTrial ? SUBSCRIPTION_STATUS.TRIAL : SUBSCRIPTION_STATUS.ACTIVE,
      startsAt: now,
      endsAt: isTrial ? trialEndsAt : endsAt,
      trialEndsAt,
      graceEndsAt: new Date((isTrial ? trialEndsAt : endsAt).getTime() + 7 * 24 * 60 * 60 * 1000),
      autoRenew: true,
    }),
  };
};

export const listSubscriptions = async (queryParams, { actorId }) =>
  withOperatorTransaction(async () => subscriptionRepository.paginateSubscriptions(queryParams), {
    actor: `operator:${actorId}`,
    reason: 'list institute subscriptions',
  });

export const changeSubscriptionPlan = async (
  subscriptionId,
  { planId, version },
  { actorId, ipAddress = null, userAgent = null },
) =>
  withOperatorTransaction(
    async () => {
      const sub = await subscriptionRepository.findById(subscriptionId);
      if (!sub) {
        throw new AppError('Subscription not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }
      const plan = await subscriptionRepository.findPlanById(planId);
      if (!plan || !plan.isActive) {
        throw new AppError('Target subscription plan is invalid or inactive.', {
          statusCode: 400,
          code: ERROR_CODES.VALIDATION_ERROR,
        });
      }

      const updated = await subscriptionRepository.updateSubscription(subscriptionId, { planId }, version);
      if (!updated) {
        throw new AppError('Subscription was modified concurrently.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }

      await recordAudit({
        instituteId: sub.instituteId,
        actor: `operator:${actorId}`,
        action: 'SUBSCRIPTION_PLAN_CHANGED',
        resourceType: 'subscription',
        resourceId: subscriptionId,
        ipAddress,
        userAgent,
        metadata: { previousPlanId: sub.planId, nextPlanId: planId },
      });

      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'change institute subscription plan' },
  );

export const renewSubscription = async (
  subscriptionId,
  { durationDays = 30, version },
  { actorId, ipAddress = null, userAgent = null },
) =>
  withOperatorTransaction(
    async () => {
      const sub = await subscriptionRepository.findById(subscriptionId);
      if (!sub) {
        throw new AppError('Subscription not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }

      const baseDate = new Date(Math.max(Date.now(), new Date(sub.endsAt).getTime()));
      const nextEndsAt = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
      const nextGraceEndsAt = new Date(nextEndsAt.getTime() + 7 * 24 * 60 * 60 * 1000);

      const updated = await subscriptionRepository.updateSubscription(
        subscriptionId,
        {
          status: SUBSCRIPTION_STATUS.ACTIVE,
          endsAt: nextEndsAt,
          graceEndsAt: nextGraceEndsAt,
        },
        version,
      );
      if (!updated) {
        throw new AppError('Subscription was modified concurrently.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }

      await recordAudit({
        instituteId: sub.instituteId,
        actor: `operator:${actorId}`,
        action: 'SUBSCRIPTION_RENEWED',
        resourceType: 'subscription',
        resourceId: subscriptionId,
        ipAddress,
        userAgent,
        metadata: { durationDays, nextEndsAt: nextEndsAt.toISOString() },
      });

      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'renew institute subscription' },
  );

export const recordInstitutePlatformPayment = async (
  instituteId,
  { subscriptionId, amountPaise, provider = 'MANUAL', providerOrderId = null, providerPaymentId = null, metadata = {} },
  { actorId, ipAddress = null, userAgent = null },
) =>
  withOperatorTransaction(
    async () => {
      const sub = await subscriptionRepository.findById(subscriptionId);
      if (!sub || sub.instituteId !== instituteId) {
        throw new AppError('Subscription not found for this institute.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }

      const payment = await subscriptionRepository.createPlatformPayment({
        instituteId,
        subscriptionId,
        amountPaise,
        provider,
        status: 'CAPTURED',
        providerOrderId,
        providerPaymentId,
        metadata,
      });

      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'PLATFORM_PAYMENT_RECORDED',
        resourceType: 'platform_payment',
        resourceId: payment.id,
        ipAddress,
        userAgent,
        metadata: { amountPaise, invoiceNumber: payment.invoiceNumber, provider },
      });

      return payment;
    },
    { actor: `operator:${actorId}`, reason: 'record platform subscription payment' },
  );

export const listInstitutePayments = async (instituteId, pagination, { actorId }) =>
  withOperatorTransaction(async () => subscriptionRepository.listPaymentsByInstitute(instituteId, pagination), {
    actor: `operator:${actorId}`,
    reason: 'list institute platform payments',
  });

// ---------------------------------------------------------------------------
// Plan usage limits (cross-module helpers; must be called inside an active transaction).
// ---------------------------------------------------------------------------

const METRIC_COUNTERS = {
  [PLAN_LIMIT_METRICS.STUDENTS]: {
    limitColumn: 'student_limit',
    label: 'student',
    // Replaced by the student module (counts edu.students) via registerUsageCounter at import time.
    count: (instituteId) => subscriptionRepository.countActiveMembersByRole(instituteId, ROLES.STUDENT),
  },
  [PLAN_LIMIT_METRICS.TEACHERS]: {
    limitColumn: 'teacher_limit',
    label: 'teacher',
    count: (instituteId) => subscriptionRepository.countActiveMembersByRole(instituteId, ROLES.TEACHER),
  },
};

/**
 * Lets the module that owns a resource supply its own usage count, so this module never reads
 * another module's tables. countFn(instituteId) runs inside the caller's transaction.
 */
export const registerUsageCounter = (metric, countFn) => {
  if (!METRIC_COUNTERS[metric] || typeof countFn !== 'function') {
    throw new Error(`Cannot register usage counter for ${metric}`);
  }
  METRIC_COUNTERS[metric] = { ...METRIC_COUNTERS[metric], count: countFn };
};

/** Throws SUBSCRIPTION_INACTIVE when the institute's subscription has lapsed past grace. */
export const assertSubscriptionEntitled = async (instituteId) => {
  const entitlement = await subscriptionRepository.findEffectiveEntitlement(instituteId);
  if (!entitlement || !entitlement.is_entitled) {
    throw new AppError('Subscription has lapsed. The institute is read-only until it is renewed.', {
      statusCode: 403,
      code: ERROR_CODES.SUBSCRIPTION_INACTIVE,
    });
  }
};

/**
 * Enforces the institute's plan limit for a metric. Takes a transaction-scoped advisory lock so
 * concurrent creations for the same institute + metric serialise; the caller must insert the new
 * record in the same transaction for the guarantee to hold.
 */
export const checkPlanLimit = async (instituteId, metric, { adding = 1 } = {}) => {
  if (!Object.values(PLAN_LIMIT_METRICS).includes(metric)) {
    throw new AppError(`Unknown plan limit metric: ${metric}`, {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }

  // Limits are central; the count and the advisory lock run in the caller's (possibly dedicated) transaction.
  const entitlement = await readCentral(instituteId, () =>
    subscriptionRepository.findEffectiveEntitlement(instituteId),
  );
  if (!entitlement || !entitlement.is_entitled) {
    throw new AppError('Institute does not have an active subscription.', {
      statusCode: 403,
      code: ERROR_CODES.SUBSCRIPTION_INACTIVE,
    });
  }

  if (metric === PLAN_LIMIT_METRICS.CUSTOM_DOMAIN) {
    if (!entitlement.custom_domain_allowed) {
      throw new AppError('Current subscription plan does not support custom domains.', {
        statusCode: 403,
        code: ERROR_CODES.PLAN_LIMIT_REACHED,
      });
    }
    return { metric, limit: null, used: null, remaining: null };
  }

  const counter = METRIC_COUNTERS[metric];
  await subscriptionRepository.lockUsageMetric(instituteId, metric);
  const limit = entitlement[counter.limitColumn];
  // Plan limits are institute-wide: count every branch, not only the caller's.
  const used = await withAllBranches(() => counter.count(instituteId));

  if (used + adding > limit) {
    throw new AppError(
      `Plan ${counter.label} limit reached (${used}/${limit}). Upgrade the subscription to add more.`,
      { statusCode: 403, code: ERROR_CODES.PLAN_LIMIT_REACHED },
    );
  }
  return { metric, limit, used, remaining: limit - used - adding };
};

export const assertCustomDomainAllowedForInstitute = async (instituteId) =>
  checkPlanLimit(instituteId, PLAN_LIMIT_METRICS.CUSTOM_DOMAIN);

/**
 * Usage report. Students live in the institute's tenant store, teachers' memberships are central, so each
 * count runs in its own detached transaction on the right database.
 */
export const getPlanUsage = async (instituteId) => {
  const entitlement = await readCentral(instituteId, () =>
    subscriptionRepository.findEffectiveEntitlement(instituteId),
  );
  if (!entitlement) {
    return null;
  }
  const students = await withDetachedRoutedTransaction(instituteId, 'system:usage-report', () =>
    METRIC_COUNTERS[PLAN_LIMIT_METRICS.STUDENTS].count(instituteId),
  );
  const teachers = await withDetachedCentralTransaction(instituteId, 'system:usage-report', () =>
    METRIC_COUNTERS[PLAN_LIMIT_METRICS.TEACHERS].count(instituteId),
  );
  return {
    subscriptionId: entitlement.subscription_id,
    planCode: entitlement.plan_code,
    status: entitlement.status,
    isEntitled: entitlement.is_entitled,
    endsAt: entitlement.ends_at,
    graceEndsAt: entitlement.grace_ends_at,
    students: { used: students, limit: entitlement.student_limit },
    teachers: { used: teachers, limit: entitlement.teacher_limit },
    customDomainAllowed: entitlement.custom_domain_allowed,
  };
};

export const getInstitutePlanUsage = async (instituteId, { actorId }) =>
  withOperatorTransaction(async () => getPlanUsage(instituteId), {
    actor: `operator:${actorId}`,
    reason: 'view institute plan usage',
  });

// ---------------------------------------------------------------------------
// Billing helpers for the billing module (call inside an active transaction).
// ---------------------------------------------------------------------------

export const findActivePlanForBilling = async (planId) => {
  const plan = await subscriptionRepository.findPlanById(planId);
  if (!plan || !plan.isActive) {
    throw new AppError('Selected subscription plan is invalid or inactive.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }
  return plan;
};

export const findLatestSubscriptionForBilling = async (instituteId) => {
  const latest = await subscriptionRepository.findLatestByInstitute(instituteId);
  if (!latest || latest.status === SUBSCRIPTION_STATUS.CANCELLED) {
    throw new AppError('Institute has no subscription that can be billed.', {
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  }
  return { id: latest.id, instituteId: latest.institute_id, planId: latest.plan_id, status: latest.status };
};

/**
 * Applies a paid billing period: locks the subscription, switches to the paid plan, and extends the
 * window from max(now, current end). Callers lock the billing order first (order -> subscription).
 */
export const applyPaidBillingPeriod = async ({ subscriptionId, planId, billingMonths }) => {
  const sub = await subscriptionRepository.lockById(subscriptionId);
  if (!sub) {
    throw new AppError('Subscription not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
  const baseMs = Math.max(Date.now(), new Date(sub.endsAt).getTime());
  const endsAt = new Date(baseMs + billingMonths * DAYS_PER_BILLING_MONTH * DAY_MS);
  const graceEndsAt = new Date(endsAt.getTime() + GRACE_PERIOD_DAYS * DAY_MS);
  const updated = await subscriptionRepository.applyPaidExtension(subscriptionId, { planId, endsAt, graceEndsAt });
  return { previous: sub, updated };
};

export const recordProviderPlatformPayment = async ({
  instituteId,
  subscriptionId,
  amountPaise,
  providerOrderId,
  providerPaymentId,
  metadata = {},
}) =>
  subscriptionRepository.createPlatformPayment({
    instituteId,
    subscriptionId,
    amountPaise,
    provider: 'RAZORPAY',
    status: 'CAPTURED',
    providerOrderId,
    providerPaymentId,
    metadata,
  });

// ---------------------------------------------------------------------------
// Lifecycle sweep: ACTIVE/TRIAL -> GRACE_PERIOD -> EXPIRED based on dates.
// ---------------------------------------------------------------------------

export const runSubscriptionLifecycle = async ({ actor = 'system:subscription-lifecycle' } = {}) =>
  withOperatorTransaction(
    async () => {
      const { movedToGrace, expired } = await subscriptionRepository.markLapsedSubscriptions();
      const transitions = [
        ...movedToGrace.map((row) => ({ row, action: 'SUBSCRIPTION_GRACE_PERIOD_STARTED' })),
        ...expired.map((row) => ({ row, action: 'SUBSCRIPTION_EXPIRED' })),
      ];
      for (const { row, action } of transitions) {
        await recordAudit({
          instituteId: row.institute_id,
          actor,
          action,
          resourceType: 'subscription',
          resourceId: row.id,
        });
      }
      return { movedToGrace: movedToGrace.length, expired: expired.length };
    },
    { actor, reason: 'subscription lifecycle sweep' },
  );
