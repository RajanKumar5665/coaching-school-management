import crypto from 'node:crypto';

import { resolvePinnedConnection } from '../../database/connection-policy.js';
import {
  databaseUrlAad,
  getInstitutePool,
  invalidateInstituteRoute,
  openVerifiedDedicatedPool,
} from '../../database/database-manager.js';
import { inspectAsRuntime, inspectCandidateDatabase } from '../../database/schema-validator.js';
import { pool as mainPool } from '../../database/pool.js';
import { runAsRouterRole, withOperatorTransaction, withPoolTransaction } from '../../database/transaction.js';
import { decryptSecret, encryptSecret } from '../../integrations/keys/key-provider.integration.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { generateOpaqueToken, sha256Hex } from '../../shared/utils/crypto.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { VERIFICATION_PURPOSE, VERIFICATION_TTL_MS } from './tenant-database.constants.js';
import { tenantDatabaseRepository } from './tenant-database.repository.js';

const verificationAad = (operatorId) => `db-verification:${operatorId}`;

const verificationFailed = (reason) =>
  new AppError('The database could not be verified.', {
    statusCode: 400,
    code: ERROR_CODES.DATABASE_VERIFICATION_FAILED,
    details: { reason },
  });

const operatorTx = (actorId, reason, fn) => withOperatorTransaction(fn, { actor: `operator:${actorId}`, reason });

/**
 * Step 3-4 of the provisioning workflow: validate the destination, inspect the prepared database, and
 * store the URL encrypted under a short-lived, single-use, operator-bound reference. The response holds
 * sanitized status only; the URL is never returned, logged or audited.
 */
export const verifyDatabaseConnection = async (
  { connectionString, purpose, instituteId = null },
  { actorId, ipAddress = null, userAgent = null },
) => {
  const pinned = await resolvePinnedConnection(connectionString);
  if (!pinned.ok) throw verificationFailed(pinned.reason);
  const result = await inspectCandidateDatabase(pinned.config);
  if (!result.ok) throw verificationFailed(result.reason);
  const { databaseId, boundInstituteId, localInstitutes } = result.identity;

  if (purpose === VERIFICATION_PURPOSE.ATTACH && (boundInstituteId !== null || localInstitutes > 0)) {
    throw verificationFailed('DATABASE_NOT_EMPTY');
  }

  const rawToken = generateOpaqueToken(32);
  const stored = await operatorTx(actorId, 'verify dedicated database connection', async () => {
    const registered = await runAsRouterRole(() => tenantDatabaseRepository.findConfigByIdentity(databaseId));
    if (purpose === VERIFICATION_PURPOSE.ATTACH && registered) throw verificationFailed('DATABASE_ALREADY_ATTACHED');
    if (
      purpose === VERIFICATION_PURPOSE.ROTATE &&
      (registered?.institute_id !== instituteId || boundInstituteId !== instituteId)
    ) {
      throw verificationFailed('DIFFERENT_DATABASE');
    }
    const { ciphertext, keyId } = encryptSecret(connectionString, verificationAad(actorId));
    const row = await runAsRouterRole(() =>
      tenantDatabaseRepository.insertVerification({
        tokenHash: sha256Hex(rawToken),
        purpose,
        operatorId: actorId,
        instituteId,
        ciphertext,
        keyId,
        databaseIdentity: databaseId,
        schemaVersion: result.schemaVersion,
        expiresAt: new Date(Date.now() + VERIFICATION_TTL_MS),
      }),
    );
    await recordAudit({
      instituteId,
      actor: `operator:${actorId}`,
      action: 'DEDICATED_DATABASE_VERIFIED',
      resourceType: 'database_verification',
      resourceId: row.id,
      ipAddress,
      userAgent,
      metadata: { purpose, schemaVersion: result.schemaVersion, databaseId },
    });
    return row;
  });

  return {
    verificationToken: rawToken,
    expiresAt: stored.expires_at,
    status: { compatible: true, schemaVersion: result.schemaVersion, databaseId, purpose },
  };
};

/**
 * Consumes a verification reference inside the caller's operator transaction and re-encrypts the URL
 * bound to the institute. Returns { ciphertext, keyId, databaseIdentity, schemaVersion }.
 */
export const consumeVerificationForInstitute = async ({ verificationToken, purpose, operatorId, instituteId }) => {
  const consumed = await runAsRouterRole(() =>
    tenantDatabaseRepository.consumeVerification({
      tokenHash: sha256Hex(verificationToken),
      operatorId,
      purpose,
      instituteId: purpose === VERIFICATION_PURPOSE.ROTATE ? instituteId : null,
    }),
  );
  if (!consumed) throw verificationFailed('VERIFICATION_EXPIRED_OR_USED');
  const url = decryptSecret(
    { ciphertext: consumed.encrypted_connection_string, keyId: consumed.key_id },
    verificationAad(operatorId),
  );
  const { ciphertext, keyId } = encryptSecret(url, databaseUrlAad(instituteId));
  return { ciphertext, keyId, databaseIdentity: consumed.database_identity, schemaVersion: consumed.schema_version };
};

/** Records the DEDICATED routing config during reservation (inside the operator transaction). */
export const recordDedicatedConfig = (instituteId, secret) =>
  runAsRouterRole(async () => {
    if (await tenantDatabaseRepository.findConfigByIdentity(secret.databaseIdentity)) {
      throw verificationFailed('DATABASE_ALREADY_ATTACHED');
    }
    return tenantDatabaseRepository.insertDedicatedConfig({ instituteId, ...secret });
  });

/**
 * Step 6: binds the dedicated database to the institute and writes local identity + defaults in one
 * pinned transaction on that database. Idempotent, so retries and reconciliation are safe.
 */
export const initializeDedicatedTenant = async ({
  instituteId,
  databaseIdentity,
  institute,
  roles,
  members,
  settings,
}) => {
  const pool = await getInstitutePool(instituteId, { allowProvisioning: true });
  await withPoolTransaction(pool, { actor: 'system:provisioning' }, async () => {
    await tenantDatabaseRepository.claimIdentity(instituteId, databaseIdentity);
    await tenantDatabaseRepository.initializeTenantRecords({ institute, roles, members, settings });
  });
};

/** Inside an operator transaction: mark the routing config usable (or not). */
export const markDatabaseStatus = (instituteId, status, { schemaVersion = null, verified = false } = {}) =>
  runAsRouterRole(() => tenantDatabaseRepository.updateConfigStatus(instituteId, { status, schemaVersion, verified }));

export const getRoutingSecret = (instituteId) =>
  runAsRouterRole(() => tenantDatabaseRepository.findConfigWithSecret(instituteId));

/** GET /operator/institutes/:id/database — sanitized status plus a live health probe. */
export const getDatabaseStatus = async (instituteId, { actorId }) => {
  const config = await operatorTx(actorId, 'view institute database status', () =>
    tenantDatabaseRepository.findConfigPublic(instituteId),
  );
  if (!config) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  let healthy = false;
  if (config.status === 'ACTIVE') {
    try {
      const pool = await getInstitutePool(instituteId);
      await pool.query('SELECT 1');
      healthy = true;
    } catch (err) {
      logger.warn('Institute database health probe failed', { instituteId, code: err?.code });
    }
  }
  return { ...config, healthy };
};

/** Re-checks role, identity binding and schema without migrating anything; updates the status. */
export const reverifyDatabase = async (instituteId, { actorId, ipAddress = null, userAgent = null }) => {
  const config = await operatorTx(actorId, 'load routing config for re-verification', () =>
    getRoutingSecret(instituteId),
  );
  if (!config) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

  let status = 'ACTIVE';
  let schemaVersion = null;
  if (config.mode === 'SHARED') {
    const client = await (await getInstitutePool(instituteId)).connect();
    try {
      const inspected = await inspectAsRuntime(client);
      schemaVersion = inspected.schemaVersion;
      if (!inspected.compatible) status = 'INCOMPATIBLE';
    } finally {
      client.release();
    }
  } else {
    try {
      const url = decryptSecret(
        { ciphertext: config.encrypted_connection_string, keyId: config.key_id },
        databaseUrlAad(instituteId),
      );
      const pool = await openVerifiedDedicatedPool(url, {
        instituteId,
        databaseIdentity: config.database_identity,
        allowUnbound: false,
      });
      const client = await pool.connect();
      try {
        schemaVersion = (await inspectAsRuntime(client)).schemaVersion;
      } finally {
        client.release();
        await pool.end();
      }
    } catch (err) {
      status = err?.code === ERROR_CODES.TENANT_SCHEMA_INCOMPATIBLE ? 'INCOMPATIBLE' : 'UNAVAILABLE';
    }
  }

  await operatorTx(actorId, 're-verify institute database', async () => {
    await markDatabaseStatus(instituteId, status, { schemaVersion, verified: status === 'ACTIVE' });
    await recordAudit({
      instituteId,
      actor: `operator:${actorId}`,
      action: 'INSTITUTE_DATABASE_REVERIFIED',
      resourceType: 'institute_database',
      resourceId: instituteId,
      ipAddress,
      userAgent,
      metadata: { mode: config.mode, status },
    });
  });
  invalidateInstituteRoute(instituteId);
  return getDatabaseStatus(instituteId, { actorId });
};

/** Rotates dedicated credentials to a verified URL for the SAME database identity, atomically. */
export const rotateDatabaseCredentials = async (
  instituteId,
  { verificationToken },
  { actorId, ipAddress = null, userAgent = null },
) => {
  const result = await operatorTx(actorId, 'rotate dedicated database credentials', async () => {
    const current = await getRoutingSecret(instituteId);
    if (current?.mode !== 'DEDICATED') {
      throw new AppError('Only dedicated databases have credentials to rotate.', {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    const secret = await consumeVerificationForInstitute({
      verificationToken,
      purpose: VERIFICATION_PURPOSE.ROTATE,
      operatorId: actorId,
      instituteId,
    });
    if (secret.databaseIdentity !== current.database_identity) throw verificationFailed('DIFFERENT_DATABASE');
    const rotated = await runAsRouterRole(() => tenantDatabaseRepository.rotateSecret(instituteId, secret));
    await recordAudit({
      instituteId,
      actor: `operator:${actorId}`,
      action: 'INSTITUTE_DATABASE_CREDENTIALS_ROTATED',
      resourceType: 'institute_database',
      resourceId: instituteId,
      ipAddress,
      userAgent,
      metadata: { credentialVersion: rotated.credentialVersion },
    });
    return rotated;
  });
  // New requests get a pool for the new version; the retired pool drains in-flight work.
  invalidateInstituteRoute(instituteId);
  return {
    credentialVersion: result.credentialVersion,
    rotatedAt: new Date().toISOString(),
    requestId: crypto.randomUUID(),
  };
};

/**
 * Before a member with a newer catalogue role is mirrored into a DEDICATED database, adds that role there
 * (databases provisioned before the role existed lack it). No-op for SHARED institutes.
 * roles: central rows { id, code, name, scope, description }.
 */
export const syncRolesToTenantStore = async (instituteId, roles) => {
  const pool = await getInstitutePool(instituteId);
  if (pool === mainPool) return;
  await withPoolTransaction(pool, { actor: 'system:role-sync' }, () => tenantDatabaseRepository.syncRoleCatalog(roles));
};
