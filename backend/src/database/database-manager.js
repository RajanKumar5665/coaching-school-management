import pg from 'pg';

import { env } from '../config/env.js';
import { ERROR_CODES } from '../shared/constants/app.constants.js';
import { AppError } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger/logger.js';
import { assertDatabaseRole } from './assert-role.js';
import { resolvePinnedConnection } from './connection-policy.js';
import { pool as mainPool, registerShutdownHook } from './pool.js';
import { inspectAsRuntime } from './schema-validator.js';

/**
 * Routes an institute to its tenant store (ARCHITECTURE §3 "Request execution"):
 * SHARED -> the main pool; DEDICATED -> a bounded pool per institute + credential version.
 * Routing config is read only through the narrow edu_router role. Nothing here ever falls back
 * to the shared database, runs DDL, or returns a connection string to a caller.
 */
const ROUTE_TTL_MS = 30_000;
const routeCache = new Map(); // instituteId -> { route, expiresAt }
const pools = new Map(); // instituteId -> { key, pool, lastUsed }
const pending = new Map(); // key -> Promise<pool>
let decrypt = null;
let limits = {
  maxPools: env.DEDICATED_POOL_MAX_POOLS,
  maxConnections: env.DEDICATED_POOL_MAX_CONNECTIONS,
  idleMs: env.DEDICATED_POOL_IDLE_MS,
};

export const databaseUrlAad = (instituteId) => `db-url:${instituteId}`;

const unavailable = () =>
  new AppError('The institute database is temporarily unavailable.', {
    statusCode: 503,
    code: ERROR_CODES.TENANT_DATABASE_UNAVAILABLE,
  });
const incompatible = () =>
  new AppError('The institute database needs maintenance before it can be used.', {
    statusCode: 503,
    code: ERROR_CODES.TENANT_SCHEMA_INCOMPATIBLE,
  });

/** Composition root injects the key-provider decrypt function (keeps database -> integrations out). */
export const configureSecretDecryptor = (fn) => {
  decrypt = fn;
};

/** Tests and operations can tighten pool bounds. */
export const configureDatabaseManager = (overrides) => {
  limits = { ...limits, ...overrides };
  evictIfNeeded();
};

/** Runs one short transaction on the main database as edu_router. */
export const withRouterClient = async (fn) => {
  const client = await mainPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE edu_router');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

const readRoute = async (instituteId) => {
  const cached = routeCache.get(instituteId);
  if (cached && cached.expiresAt > Date.now()) return cached.route;
  const route = await withRouterClient(async (client) => {
    const { rows } = await client.query(
      `SELECT c.mode, c.status, c.credential_version, c.encrypted_connection_string, c.key_id, c.database_identity,
              i.status AS institute_status
       FROM edu.institute_database_configs c
       JOIN edu.institutes i ON i.id = c.institute_id AND i.deleted_at IS NULL
       WHERE c.institute_id = $1`,
      [instituteId],
    );
    return rows[0] ?? null;
  });
  if (route) routeCache.set(instituteId, { route, expiresAt: Date.now() + ROUTE_TTL_MS });
  return route;
};

/** Sanitised routing facts (no secrets) for context resolution and status endpoints. */
export const getInstituteRoute = async (instituteId) => {
  const route = await readRoute(instituteId);
  return route && { mode: route.mode, status: route.status, credentialVersion: route.credential_version };
};

/**
 * Opens a pool for a decrypted URL and proves it is the expected, safe, compatible database before
 * anyone uses it. Shared by routing and provisioning; never cached here.
 */
export const openVerifiedDedicatedPool = async (connectionString, { instituteId, databaseIdentity, allowUnbound }) => {
  // The destination policy is re-checked every time a pool is created (DNS may have changed).
  const pinned = await resolvePinnedConnection(connectionString);
  if (!pinned.ok) {
    logger.warn('Dedicated database destination rejected', { instituteId, reason: pinned.reason });
    throw unavailable();
  }
  const dedicated = new pg.Pool({
    ...pinned.config,
    max: limits.maxConnections,
    idleTimeoutMillis: limits.idleMs,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
    application_name: 'edu-tenant',
  });
  dedicated.on('error', (err) => logger.error('Dedicated pool error', { instituteId, code: err?.code }));

  let client;
  try {
    client = await dedicated.connect();
  } catch (err) {
    await dedicated.end().catch(() => {});
    logger.warn('Dedicated database unreachable', { instituteId, code: err?.code });
    throw unavailable();
  }
  try {
    await assertDatabaseRole(client);
    const status = await inspectAsRuntime(client);
    if (!status.compatible || status.identity?.mode !== 'DEDICATED' || status.identity.holdsPlatformStream)
      throw incompatible();
    const boundOk = status.boundInstituteId === instituteId || (allowUnbound && status.boundInstituteId === null);
    if (status.databaseId !== databaseIdentity || !boundOk) throw incompatible();
    client.release();
    return dedicated;
  } catch (err) {
    client.release();
    await dedicated.end().catch(() => {});
    if (err instanceof AppError) throw err;
    logger.warn('Dedicated database rejected', { instituteId, reason: err?.message?.slice(0, 120) });
    throw incompatible();
  }
};

const retire = (instituteId) => {
  const entry = pools.get(instituteId);
  if (!entry) return;
  pools.delete(instituteId);
  // end() waits for checked-out clients to be released, so in-flight requests finish (drain).
  entry.pool.end().catch((err) => logger.warn('Pool drain failed', { instituteId, code: err?.code }));
};

const evictIfNeeded = () => {
  while (pools.size > limits.maxPools) {
    const [oldestId] = [...pools.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    retire(oldestId);
  }
};

/**
 * Returns the pool for an institute's tenant store. allowProvisioning lets the provisioning workflow
 * reach a database that is still PENDING_VERIFICATION and not yet bound.
 */
export const getInstitutePool = async (instituteId, { allowProvisioning = false } = {}) => {
  const route = await readRoute(instituteId);
  if (!route) throw unavailable();
  const usable = route.status === 'ACTIVE' || (allowProvisioning && route.status === 'PENDING_VERIFICATION');
  if (!usable) throw route.status === 'INCOMPATIBLE' ? incompatible() : unavailable();
  if (route.mode === 'SHARED') return mainPool;

  const key = `${instituteId}:${route.credential_version}`;
  const existing = pools.get(instituteId);
  if (existing?.key === key) {
    existing.lastUsed = Date.now();
    evictIfNeeded();
    return existing.pool;
  }
  if (!pending.has(key)) {
    const creation = (async () => {
      if (!decrypt) throw unavailable();
      const url = decrypt(
        { ciphertext: route.encrypted_connection_string, keyId: route.key_id },
        databaseUrlAad(instituteId),
      );
      const verified = await openVerifiedDedicatedPool(url, {
        instituteId,
        databaseIdentity: route.database_identity,
        allowUnbound: allowProvisioning,
      });
      if (pools.has(instituteId)) retire(instituteId); // older credential version
      pools.set(instituteId, { key, pool: verified, lastUsed: Date.now() });
      evictIfNeeded();
      return verified;
    })().finally(() => pending.delete(key));
    pending.set(key, creation);
  }
  return pending.get(key);
};

/** Drop cached routing and drain the pool (after rotation, suspension, re-verification). */
export const invalidateInstituteRoute = (instituteId) => {
  routeCache.delete(instituteId);
  retire(instituteId);
};

export const dedicatedPoolStats = () => ({ pools: pools.size, maxPools: limits.maxPools });

export const closeAllDedicatedPools = async () => {
  const all = [...pools.values()];
  pools.clear();
  routeCache.clear();
  await Promise.all(all.map((entry) => entry.pool.end().catch(() => {})));
};

registerShutdownHook(closeAllDedicatedPools);
