import crypto from 'node:crypto';

import { env } from '../../config/env.js';
import { invalidateInstituteRoute } from '../../database/database-manager.js';
import { withInstituteTransaction, withOperatorTransaction, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, INSTITUTE_STATUS, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { recordAudit } from '../audit/audit.service.js';
import { createInitialDomainsForInstitute } from '../domain/domain.service.js';
import { initializeInstituteModules } from '../entitlement/entitlement.service.js';
import { INVITATION_PURPOSE } from '../invitation/invitation.constants.js';
import { createInvitation, notifyAccessGranted } from '../invitation/invitation.service.js';
import { provisionInitialSubscription } from '../subscription/subscription.service.js';
import {
  consumeVerificationForInstitute,
  getRoutingSecret,
  initializeDedicatedTenant,
  markDatabaseStatus,
  recordDedicatedConfig,
} from '../tenant-database/tenant-database.service.js';
import { findOrCreateInstituteUser } from '../user/user.service.js';
import { buildQrInviteArtifacts } from './institute.helper.js';
import { instituteRepository } from './institute.repository.js';

/**
 * Provisions a SHARED institute in one operator transaction on the main database (ARCHITECTURE §3
 * step 6 allows this for shared mode). The owner receives a single-use activation invitation through
 * the outbox after commit; no password is ever generated. Retrying with the same idempotency key
 * returns the existing institute instead of creating a second one.
 */
const idempotencyKeyFor = (payload) =>
  payload.idempotencyKey ? `console:${payload.idempotencyKey}` : `auto:${crypto.randomUUID()}`;

/** The modules a plan switches on (plan.features.modules), or undefined when the plan does not list any. */
const planModules = (plan) => (Array.isArray(plan?.features?.modules) ? plan.features.modules : undefined);

/** Modules for a new institute: the operator's own choice, else the plan's, else the catalogue defaults. */
const modulesFor = (payload, plan) => payload.modules ?? planModules(plan);

export const createInstitute = async (payload, ctx) =>
  payload.databaseMode === 'DEDICATED' ? createDedicatedInstitute(payload, ctx) : createSharedInstitute(payload, ctx);

const createSharedInstitute = async (payload, { actorId, ipAddress = null, userAgent = null }) => {
  const idempotencyKey = idempotencyKeyFor(payload);

  return withOperatorTransaction(
    async () => {
      const replay = await instituteRepository.findProvisioningJobByKey(idempotencyKey);
      if (replay) {
        const institute = await instituteRepository.findById(replay.institute_id);
        return { institute, replayed: true, provisioningStatus: replay.status };
      }

      const institute = await instituteRepository.createInstitute({
        name: payload.name,
        slug: payload.subdomain,
        type: payload.type,
        email: payload.ownerEmail,
        phone: payload.ownerMobile,
        address: payload.address,
        description: payload.description || null,
        logoUrl: payload.logoUrl || null,
      });
      const job = await instituteRepository.recordSharedProvisioning({
        instituteId: institute.id,
        idempotencyKey,
        operatorId: actorId,
      });

      const owner = await findOrCreateInstituteUser({
        email: payload.ownerEmail,
        phone: payload.ownerMobile,
        fullName: payload.ownerName,
      });
      const ownerRole = await instituteRepository.findRoleByCode(ROLES.INSTITUTE_OWNER);
      if (!ownerRole) {
        throw new AppError('INSTITUTE_OWNER role is not seeded.', {
          statusCode: 500,
          code: ERROR_CODES.INTERNAL_ERROR,
          isOperational: false,
        });
      }
      await instituteRepository.createMembership({
        instituteId: institute.id,
        userId: owner.user.id,
        roleId: ownerRole.id,
      });

      const { plan, subscription } = await provisionInitialSubscription({
        instituteId: institute.id,
        planId: payload.subscriptionPlanId,
        isTrial: Boolean(payload.isTrial),
      });
      await initializeInstituteModules(institute.id, modulesFor(payload, plan), actorId, {
        strict: Boolean(payload.modules),
      });
      await instituteRepository.initializeDefaults({
        instituteId: institute.id,
        instituteName: institute.name,
        instituteType: institute.type,
        templateKey: payload.websiteTemplate,
        contactEmail: payload.ownerEmail,
        contactPhone: payload.ownerMobile,
        address: payload.address,
      });
      const domains = await createInitialDomainsForInstitute({
        instituteId: institute.id,
        subdomainSlug: payload.subdomain,
        customDomain: payload.customDomain || null,
      });
      const qr = await buildQrInviteArtifacts({
        instituteId: institute.id,
        qrVersion: institute.registrationQrVersion,
        baseUrl: env.PUBLIC_BASE_URL,
        secret: env.QR_SIGNING_SECRET,
      });

      // Delivered by the outbox after this transaction commits (never inside it).
      if (owner.needsActivation) {
        await createInvitation({
          instituteId: institute.id,
          userId: owner.user.id,
          purpose: INVITATION_PURPOSE.OWNER,
          createdBy: `operator:${actorId}`,
        });
      } else {
        await notifyAccessGranted({ instituteId: institute.id, userId: owner.user.id });
      }

      await recordAudit({
        instituteId: institute.id,
        actor: `operator:${actorId}`,
        action: 'INSTITUTE_CREATED',
        resourceType: 'institute',
        resourceId: institute.id,
        ipAddress,
        userAgent,
        metadata: {
          code: institute.code,
          slug: institute.slug,
          planCode: plan.code,
          databaseMode: 'SHARED',
          ownerUserId: owner.user.id,
          ownerInvited: owner.needsActivation,
          modules: payload.modules ? 'custom' : planModules(plan) ? 'plan' : 'defaults',
        },
      });

      return {
        institute,
        owner: owner.user,
        ownerInvitationQueued: owner.needsActivation,
        provisioningStatus: job.status,
        subscription,
        plan,
        domains,
        qr,
      };
    },
    { actor: `operator:${actorId}`, reason: 'provision new institute' },
  );
};

export const listInstitutes = async (queryParams, { actorId }) =>
  withOperatorTransaction(async () => instituteRepository.paginate(queryParams), {
    actor: `operator:${actorId}`,
    reason: 'list institutes',
  });

export const getInstituteDetail = async (instituteId, { actorId }) =>
  withOperatorTransaction(
    async () => {
      const institute = await instituteRepository.findById(instituteId);
      if (!institute) {
        throw new AppError('Institute not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }
      const relations = await instituteRepository.getDetailRelations(instituteId);
      const qr = await buildQrInviteArtifacts({
        instituteId: institute.id,
        qrVersion: institute.registrationQrVersion,
        baseUrl: env.PUBLIC_BASE_URL,
        secret: env.QR_SIGNING_SECRET,
      });
      return { institute, ...relations, qr };
    },
    { actor: `operator:${actorId}`, reason: 'view institute details' },
  );

export const updateInstitute = async (instituteId, payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const { version, ...fields } = payload;
      const updated = await instituteRepository.updateInstitute(instituteId, fields, version);
      if (!updated) {
        throw new AppError('Institute not found or modified concurrently.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }
      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'INSTITUTE_UPDATED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress,
        userAgent,
        metadata: fields,
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'update institute details' },
  );

export const setInstituteStatus = async (
  instituteId,
  status,
  version,
  { actorId, ipAddress = null, userAgent = null },
) =>
  withOperatorTransaction(
    async () => {
      const updated = await instituteRepository.setStatus(instituteId, status, version);
      if (!updated) {
        throw new AppError('Institute not found or version mismatch.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }
      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: status === INSTITUTE_STATUS.SUSPENDED ? 'INSTITUTE_SUSPENDED' : 'INSTITUTE_ACTIVATED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress,
        userAgent,
        metadata: { status },
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: `set institute status ${status}` },
  ).then((updated) => {
    // Suspension/activation must take effect on routing immediately.
    invalidateInstituteRoute(instituteId);
    return updated;
  });

export const rotateInstituteQr = async (instituteId, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const updated = await instituteRepository.incrementQrVersion(instituteId);
      if (!updated) {
        throw new AppError('Institute not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }
      const qr = await buildQrInviteArtifacts({
        instituteId: updated.id,
        qrVersion: updated.registrationQrVersion,
        baseUrl: env.PUBLIC_BASE_URL,
        secret: env.QR_SIGNING_SECRET,
      });
      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'INSTITUTE_QR_ROTATED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress,
        userAgent,
        metadata: { registrationQrVersion: updated.registrationQrVersion },
      });
      return { institute: updated, qr };
    },
    { actor: `operator:${actorId}`, reason: 'rotate institute registration QR' },
  );

// ---------------------------------------------------------------------------------------------
// DEDICATED provisioning (ARCHITECTURE §3 steps 5-8). Three stages, no distributed transaction:
// reserve centrally -> initialise the tenant database -> activate centrally and only then invite.
// ---------------------------------------------------------------------------------------------

const sanitizedErrorCode = (err) =>
  (err instanceof AppError ? err.code : err?.code ? `SQLSTATE_${err.code}` : 'TENANT_INIT_FAILED').slice(0, 100);

/** Stage 3: compare-and-set to ACTIVE; the winner marks routing usable and queues the owner message. */
const finalizeProvisioning = async (instituteId, actor) => {
  const activated = await withOperatorTransaction(
    async () => {
      const institute = await instituteRepository.completeProvisioning(instituteId);
      if (!institute) return null;
      await markDatabaseStatus(instituteId, 'ACTIVE', { verified: true });
      const { defaults } = await instituteRepository.loadTenantSeed(instituteId);
      if (defaults.ownerNeedsActivation) {
        await createInvitation({
          instituteId,
          userId: defaults.ownerUserId,
          purpose: INVITATION_PURPOSE.OWNER,
          createdBy: actor,
        });
      } else {
        await notifyAccessGranted({ instituteId, userId: defaults.ownerUserId });
      }
      await recordAudit({
        instituteId,
        actor,
        action: 'INSTITUTE_ACTIVATED_AFTER_PROVISIONING',
        resourceType: 'institute',
        resourceId: instituteId,
      });
      return institute;
    },
    { actor, reason: 'activate provisioned institute' },
  );
  invalidateInstituteRoute(instituteId);
  return { status: 'ACTIVE', activatedNow: Boolean(activated) };
};

/**
 * Stages 2+3, idempotent: safe for the first attempt, operator retries and the reconciler. A failure
 * leaves PROVISIONING_FAILED with a sanitized code and routing disabled; nothing is rolled back destructively.
 */
export const runTenantInitialization = async (instituteId, actor) => {
  const { seed, config } = await withOperatorTransaction(
    async () => ({
      seed: await instituteRepository.loadTenantSeed(instituteId),
      config: await getRoutingSecret(instituteId),
    }),
    { actor, reason: 'load tenant initialisation data' },
  );
  try {
    await initializeDedicatedTenant({
      instituteId,
      databaseIdentity: config.database_identity,
      institute: seed.institute,
      roles: seed.roles,
      members: seed.members,
      settings: {
        templateKey: seed.defaults.templateKey ?? 'classic-school',
        contactInfo: seed.defaults.contactInfo ?? {},
      },
    });
  } catch (err) {
    const errorCode = sanitizedErrorCode(err);
    logger.warn('Tenant initialisation failed', { instituteId, errorCode });
    await withOperatorTransaction(
      async () => {
        await instituteRepository.markProvisioningFailed(instituteId, { step: 'TENANT_INIT', errorCode });
        await recordAudit({
          instituteId,
          actor,
          action: 'INSTITUTE_PROVISIONING_FAILED',
          resourceType: 'institute',
          resourceId: instituteId,
          metadata: { step: 'TENANT_INIT', errorCode },
        });
      },
      { actor, reason: 'record provisioning failure' },
    );
    invalidateInstituteRoute(instituteId);
    return { status: 'PROVISIONING_FAILED', lastErrorCode: errorCode };
  }
  return finalizeProvisioning(instituteId, actor);
};

/** Stage 1 + the first attempt at stages 2-3. Requires a fresh ATTACH verification reference. */
const createDedicatedInstitute = async (payload, { actorId, ipAddress = null, userAgent = null }) => {
  const idempotencyKey = idempotencyKeyFor(payload);
  const actor = `operator:${actorId}`;
  const reserved = await withOperatorTransaction(
    async () => {
      const replay = await instituteRepository.findProvisioningJobByKey(idempotencyKey);
      if (replay) {
        return {
          institute: await instituteRepository.findById(replay.institute_id),
          replayed: true,
          provisioningStatus: replay.status,
        };
      }
      const institute = await instituteRepository.createInstitute({
        name: payload.name,
        slug: payload.subdomain,
        type: payload.type,
        email: payload.ownerEmail,
        phone: payload.ownerMobile,
        address: payload.address,
        description: payload.description || null,
        logoUrl: payload.logoUrl || null,
        status: INSTITUTE_STATUS.PROVISIONING,
      });
      const secret = await consumeVerificationForInstitute({
        verificationToken: payload.verificationToken,
        purpose: 'ATTACH',
        operatorId: actorId,
        instituteId: institute.id,
      });
      await recordDedicatedConfig(institute.id, secret);

      const owner = await findOrCreateInstituteUser({
        email: payload.ownerEmail,
        phone: payload.ownerMobile,
        fullName: payload.ownerName,
      });
      const ownerRole = await instituteRepository.findRoleByCode(ROLES.INSTITUTE_OWNER);
      await instituteRepository.createMembership({
        instituteId: institute.id,
        userId: owner.user.id,
        roleId: ownerRole.id,
      });
      await instituteRepository.createProvisioningJob({
        instituteId: institute.id,
        idempotencyKey,
        operatorId: actorId,
        tenantDefaults: {
          templateKey: payload.websiteTemplate,
          contactInfo: { email: payload.ownerEmail, phone: payload.ownerMobile, address: payload.address },
          ownerUserId: owner.user.id,
          ownerNeedsActivation: owner.needsActivation,
        },
      });
      const { plan, subscription } = await provisionInitialSubscription({
        instituteId: institute.id,
        planId: payload.subscriptionPlanId,
        isTrial: Boolean(payload.isTrial),
      });
      await initializeInstituteModules(institute.id, modulesFor(payload, plan), actorId, {
        strict: Boolean(payload.modules),
      });
      const domains = await createInitialDomainsForInstitute({
        instituteId: institute.id,
        subdomainSlug: payload.subdomain,
        customDomain: payload.customDomain || null,
      });
      const qr = await buildQrInviteArtifacts({
        instituteId: institute.id,
        qrVersion: institute.registrationQrVersion,
        baseUrl: env.PUBLIC_BASE_URL,
        secret: env.QR_SIGNING_SECRET,
      });
      await recordAudit({
        instituteId: institute.id,
        actor,
        action: 'INSTITUTE_RESERVED',
        resourceType: 'institute',
        resourceId: institute.id,
        ipAddress,
        userAgent,
        metadata: {
          code: institute.code,
          slug: institute.slug,
          planCode: plan.code,
          databaseMode: 'DEDICATED',
          databaseId: secret.databaseIdentity,
        },
      });
      return { institute, owner: owner.user, plan, subscription, domains, qr };
    },
    { actor, reason: 'reserve dedicated institute' },
  );
  if (reserved.replayed) return reserved;

  const outcome = await runTenantInitialization(reserved.institute.id, actor);
  return {
    ...reserved,
    institute: { ...reserved.institute, status: outcome.status },
    provisioningStatus: outcome.status,
    lastErrorCode: outcome.lastErrorCode ?? null,
    ownerInvitationQueued: outcome.status === 'ACTIVE',
  };
};

/** POST /operator/institutes/:id/provisioning/retry */
export const retryProvisioning = async (instituteId, { actorId, ipAddress = null, userAgent = null }) => {
  const actor = `operator:${actorId}`;
  await withOperatorTransaction(
    async () => {
      const job = await instituteRepository.lockProvisioningJob(instituteId);
      if (!job) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
      if (job.status === 'ACTIVE') {
        throw new AppError('Provisioning is already complete.', {
          statusCode: 409,
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
        });
      }
      await instituteRepository.markProvisioningRetry(instituteId);
      await recordAudit({
        instituteId,
        actor,
        action: 'INSTITUTE_PROVISIONING_RETRIED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress,
        userAgent,
      });
    },
    { actor, reason: 'retry institute provisioning' },
  );
  const outcome = await runTenantInitialization(instituteId, actor);
  return { ...outcome, job: await getProvisioningStatus(instituteId, { actorId }) };
};

export const getProvisioningStatus = (instituteId, { actorId }) =>
  withOperatorTransaction(() => instituteRepository.findProvisioningJob(instituteId), {
    actor: `operator:${actorId}`,
    reason: 'view provisioning status',
  });

/** Reconciler: resumes jobs stuck in PROVISIONING (e.g. a crash after the tenant commit). */
export const reconcileProvisioning = async ({ olderThanSeconds = 300 } = {}) => {
  const actor = 'system:provisioning-reconciler';
  const stale = await withOperatorTransaction(() => instituteRepository.listStaleProvisioningJobs(olderThanSeconds), {
    actor,
    reason: 'find stale provisioning jobs',
  });
  const results = [];
  for (const { institute_id: instituteId } of stale) {
    results.push({ instituteId, ...(await runTenantInitialization(instituteId, actor)) });
  }
  return results;
};

/** GET /institute/profile: served from the institute's routed store (shared or dedicated). */
export const getTenantProfile = async (ctx) =>
  withTenantContext(ctx, async () => {
    const profile = await instituteRepository.findTenantProfile(ctx.instituteId);
    if (!profile) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    return { ...profile, databaseMode: ctx.databaseMode };
  });

/** Institute-side download of the current registration QR (versioned, signed; central institute row). */
export const getRegistrationQr = (ctx) =>
  withInstituteTransaction(
    { instituteId: ctx.instituteId, actor: `user:${ctx.userId}`, userId: ctx.userId },
    async () => {
      const institute = await instituteRepository.findById(ctx.instituteId);
      if (!institute) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
      const qr = await buildQrInviteArtifacts({
        instituteId: institute.id,
        qrVersion: institute.registrationQrVersion,
        baseUrl: env.PUBLIC_BASE_URL,
        secret: env.QR_SIGNING_SECRET,
      });
      return { instituteCode: institute.code, qrVersion: institute.registrationQrVersion, ...qr };
    },
  );
