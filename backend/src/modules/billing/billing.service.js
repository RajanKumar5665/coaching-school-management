import { env } from '../../config/env.js';
import { withInstituteTransaction, withOperatorTransaction } from '../../database/transaction.js';
import {
  createRazorpayOrder,
  getRazorpayPublicKeyId,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from '../../integrations/payment/razorpay.integration.js';
import { BILLING_ORDER_STATUS, ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { sha256Hex } from '../../shared/utils/crypto.util.js';
import {
  FEE_ORDER_NEEDS_REVIEW,
  failFeeOrderFromWebhook,
  settleFeeOrderFromWebhook,
} from '../fee/fee-online.service.js';
import { recordAudit } from '../audit/audit.service.js';
import {
  applyPaidBillingPeriod,
  findActivePlanForBilling,
  findLatestSubscriptionForBilling,
  getPlanUsage,
  recordProviderPlatformPayment,
} from '../subscription/subscription.service.js';
import { SETTLEMENT_OUTCOME, WEBHOOK_SETTLE_EVENTS, WEBHOOK_FAILED_EVENT } from './billing.constants.js';
import { billingRepository } from './billing.repository.js';

const WEBHOOK_ACTOR = 'system:razorpay-webhook';

/**
 * Runs fn in the transaction that matches who is acting:
 * operators use the operator role; institute users stay inside their tenant (RLS).
 */
const runScoped = (scope, reason, fn) => {
  if (scope.kind === 'operator') {
    return withOperatorTransaction(fn, { actor: `operator:${scope.actorId}`, reason });
  }
  return withInstituteTransaction(
    { instituteId: scope.instituteId, actor: `user:${scope.userId}`, userId: scope.userId },
    fn,
  );
};

const actorLabel = (scope) => (scope.kind === 'operator' ? `operator:${scope.actorId}` : `user:${scope.userId}`);

const signatureInvalid = () =>
  new AppError('Payment signature verification failed.', {
    statusCode: 400,
    code: ERROR_CODES.PAYMENT_SIGNATURE_INVALID,
  });

/**
 * Creates a Razorpay order for the institute's next billing period.
 * The provider call happens outside any DB transaction so no connection is pinned during network I/O.
 */
export const createBillingOrder = async (instituteId, { planId, billingMonths = 1 }, scope) => {
  const quote = await runScoped(scope, 'quote subscription billing order', async () => {
    const subscription = await findLatestSubscriptionForBilling(instituteId);
    const plan = await findActivePlanForBilling(planId || subscription.planId);
    const amountPaise = plan.monthlyPricePaise * billingMonths;
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      throw new AppError('This plan has no payable amount.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    return { subscription, plan, amountPaise };
  });

  const providerOrder = await createRazorpayOrder({
    amountPaise: quote.amountPaise,
    receipt: `sub-${quote.subscription.id.slice(0, 8)}-${Date.now()}`,
    notes: { instituteId, subscriptionId: quote.subscription.id, planCode: quote.plan.code },
  });

  const order = await runScoped(scope, 'create subscription billing order', async () => {
    const created = await billingRepository.createOrder({
      instituteId,
      subscriptionId: quote.subscription.id,
      planId: quote.plan.id,
      billingMonths,
      amountPaise: quote.amountPaise,
      providerOrderId: providerOrder.providerOrderId,
      createdBy: actorLabel(scope),
    });
    await recordAudit({
      instituteId,
      actor: actorLabel(scope),
      action: 'BILLING_ORDER_CREATED',
      resourceType: 'billing_order',
      resourceId: created.id,
      ipAddress: scope.ipAddress || null,
      userAgent: scope.userAgent || null,
      metadata: { planCode: quote.plan.code, billingMonths, amountPaise: quote.amountPaise },
    });
    return created;
  });

  return {
    order,
    checkout: {
      keyId: getRazorpayPublicKeyId(),
      orderId: order.providerOrderId,
      amountPaise: order.amountPaise,
      currency: order.currency,
      name: env.APP_NAME,
      description: `${quote.plan.name} plan, ${billingMonths} month(s)`,
    },
  };
};

/**
 * Settles a captured provider payment against its billing order. Idempotent: the order row is
 * locked first (order -> subscription lock order), and an already-paid order is returned unchanged.
 * Must run inside an operator transaction.
 */
const settleOrderPayment = async ({ providerOrderId, providerPaymentId, amountPaise = null, actor, source }) => {
  const order = await billingRepository.lockByProviderOrderId(providerOrderId);
  if (!order) {
    return { outcome: SETTLEMENT_OUTCOME.UNKNOWN_ORDER };
  }
  if (order.status === BILLING_ORDER_STATUS.PAID) {
    return { outcome: SETTLEMENT_OUTCOME.ALREADY_PAID, order };
  }
  if (amountPaise !== null && amountPaise !== order.amountPaise) {
    await recordAudit({
      instituteId: order.instituteId,
      actor,
      action: 'PLATFORM_PAYMENT_AMOUNT_MISMATCH',
      resourceType: 'billing_order',
      resourceId: order.id,
      metadata: { expectedPaise: order.amountPaise, receivedPaise: amountPaise, source },
    });
    return { outcome: SETTLEMENT_OUTCOME.AMOUNT_MISMATCH, order };
  }

  const payment = await recordProviderPlatformPayment({
    instituteId: order.instituteId,
    subscriptionId: order.subscriptionId,
    amountPaise: order.amountPaise,
    providerOrderId,
    providerPaymentId,
    metadata: { billingOrderId: order.id, billingMonths: order.billingMonths, source },
  });
  const paidOrder = await billingRepository.markPaid(order.id, payment.id);
  const { previous, updated } = await applyPaidBillingPeriod({
    subscriptionId: order.subscriptionId,
    planId: order.planId,
    billingMonths: order.billingMonths,
  });

  await recordAudit({
    instituteId: order.instituteId,
    actor,
    action: 'PLATFORM_PAYMENT_CAPTURED',
    resourceType: 'platform_payment',
    resourceId: payment.id,
    metadata: {
      billingOrderId: order.id,
      invoiceNumber: payment.invoiceNumber,
      amountPaise: payment.amountPaise,
      previousPlanId: previous.planId,
      planId: order.planId,
      endsAt: updated.endsAt,
      source,
    },
  });

  return { outcome: SETTLEMENT_OUTCOME.SETTLED, order: paidOrder, payment, subscription: updated };
};

/** Checkout callback from the institute portal (Razorpay handler response). */
export const verifyCheckoutPayment = async (instituteId, orderId, body, scope) => {
  const order = await runScoped(scope, 'load billing order for verification', async () =>
    billingRepository.findById(orderId),
  );
  if (!order || order.instituteId !== instituteId) {
    throw new AppError('Billing order not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
  if (order.providerOrderId !== body.razorpayOrderId) {
    throw signatureInvalid();
  }
  const valid = verifyCheckoutSignature({
    providerOrderId: body.razorpayOrderId,
    providerPaymentId: body.razorpayPaymentId,
    signature: body.razorpaySignature,
  });
  if (!valid) {
    throw signatureInvalid();
  }

  const actor = actorLabel(scope);
  const result = await withOperatorTransaction(
    async () =>
      settleOrderPayment({
        providerOrderId: body.razorpayOrderId,
        providerPaymentId: body.razorpayPaymentId,
        actor,
        source: 'checkout',
      }),
    { actor, reason: 'settle signature-verified subscription payment' },
  );

  return {
    outcome: result.outcome,
    order: result.order,
    invoiceNumber: result.payment?.invoiceNumber ?? null,
    subscription: result.subscription ?? null,
  };
};

/**
 * Razorpay webhook. Signature is verified over the raw body; each provider event id is processed once.
 * Returns an outcome string; only signature/parse problems raise errors.
 */
export const handleRazorpayWebhook = async ({ rawBody, signature, eventId }) => {
  if (!verifyWebhookSignature(rawBody, signature)) {
    throw new AppError('Webhook signature verification failed.', {
      statusCode: 401,
      code: ERROR_CODES.PAYMENT_SIGNATURE_INVALID,
    });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError('Webhook body is not valid JSON.', { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
  }

  const eventType = typeof event?.event === 'string' ? event.event.slice(0, 100) : 'unknown';
  const payloadSha256 = sha256Hex(rawBody);
  const providerEventId = eventId || payloadSha256;
  const payment = event?.payload?.payment?.entity || null;

  return withOperatorTransaction(
    async () => {
      const alreadySeen = await billingRepository.lockAndFindWebhookEvent('RAZORPAY', providerEventId);
      if (alreadySeen) {
        return { outcome: SETTLEMENT_OUTCOME.DUPLICATE_EVENT };
      }

      let outcome = SETTLEMENT_OUTCOME.IGNORED;
      if (WEBHOOK_SETTLE_EVENTS.has(eventType) && payment?.order_id && payment?.id) {
        if (payment.currency !== 'INR' || !Number.isSafeInteger(payment.amount)) {
          outcome = SETTLEMENT_OUTCOME.AMOUNT_MISMATCH;
        } else {
          const settlement = {
            providerOrderId: String(payment.order_id),
            providerPaymentId: String(payment.id),
            amountPaise: payment.amount,
            actor: WEBHOOK_ACTOR,
            source: `webhook:${eventType}`,
          };
          ({ outcome } = await settleOrderPayment(settlement));
          if (outcome === SETTLEMENT_OUTCOME.UNKNOWN_ORDER) {
            // Not a subscription order: an institute's online fee order, routed to its own database.
            const fee = await settleFeeOrderFromWebhook(settlement);
            if (fee) outcome = `FEE_${fee.outcome}`;
          }
        }
      } else if (eventType === WEBHOOK_FAILED_EVENT && payment?.order_id) {
        const reason = String(payment.error_description || payment.error_code || 'Payment failed').slice(0, 200);
        const failed = await billingRepository.markFailed(String(payment.order_id), reason);
        outcome = failed ? SETTLEMENT_OUTCOME.MARKED_FAILED : SETTLEMENT_OUTCOME.IGNORED;
        if (!failed) {
          const fee = await failFeeOrderFromWebhook({
            providerOrderId: String(payment.order_id),
            reason,
            actor: WEBHOOK_ACTOR,
          });
          if (fee) outcome = `FEE_${fee}`;
        }
        if (failed) {
          await recordAudit({
            instituteId: failed.instituteId,
            actor: WEBHOOK_ACTOR,
            action: 'PLATFORM_PAYMENT_FAILED',
            resourceType: 'billing_order',
            resourceId: failed.id,
            metadata: { reason },
          });
        }
      }

      if (
        [SETTLEMENT_OUTCOME.AMOUNT_MISMATCH, SETTLEMENT_OUTCOME.UNKNOWN_ORDER].includes(outcome) ||
        [`FEE_${SETTLEMENT_OUTCOME.AMOUNT_MISMATCH}`, `FEE_${FEE_ORDER_NEEDS_REVIEW}`].includes(outcome)
      ) {
        logger.warn('Razorpay webhook needs review', { eventType, outcome });
      }

      await billingRepository.recordWebhookEvent({
        provider: 'RAZORPAY',
        providerEventId,
        eventType,
        payloadSha256,
        outcome,
      });
      return { outcome };
    },
    { actor: WEBHOOK_ACTOR, reason: 'process razorpay webhook event' },
  );
};

export const listBillingOrders = async (instituteId, pagination, scope) =>
  runScoped(scope, 'list subscription billing orders', async () =>
    billingRepository.paginateByInstitute(instituteId, pagination),
  );

export const getUsageForInstitute = async (instituteId, scope) =>
  runScoped(scope, 'view institute plan usage', async () => getPlanUsage(instituteId));
