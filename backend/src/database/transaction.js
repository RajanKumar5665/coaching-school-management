import { AsyncLocalStorage } from 'node:async_hooks';

import { ERROR_CODES } from '../shared/constants/app.constants.js';
import { AppError } from '../shared/errors/app-error.js';
import { getInstitutePool } from './database-manager.js';
import { pool as mainPool } from './pool.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']);
const MAX_RETRIES = 3;

const txStorage = new AsyncLocalStorage();

export const getTransactionContext = () => txStorage.getStore() || null;

export const getTransactionClient = () => {
  const store = txStorage.getStore();
  return store ? store.client : null;
};

// '' = every branch (system jobs, operator, central work); '*' = every branch for an all-branch member;
// otherwise a comma-separated list of branch ids. Read by edu.branch_visible() in the restrictive policies.
const BRANCH_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BRANCH_SCOPE_REGEX = new RegExp(`^(|\\*|${BRANCH_ID}(,${BRANCH_ID})*)$`, 'i');
const BRANCH_ID_REGEX = new RegExp(`^${BRANCH_ID}$`, 'i');
// Matches no branch at all (a member with no accessible branch).
export const NO_BRANCH_SCOPE = '00000000-0000-0000-0000-000000000000';

const assertBranchArgs = (branchScope, branchId) => {
  if (!BRANCH_SCOPE_REGEX.test(branchScope) || !(branchId === '' || BRANCH_ID_REGEX.test(branchId))) {
    throw new AppError('Invalid branch scope for transaction.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }
};

const runInTransaction = async (
  {
    mode,
    instituteId = null,
    userId = null,
    actor,
    role,
    pool = mainPool,
    detached = false,
    branchScope = '',
    branchId = '',
  },
  fn,
) => {
  assertBranchArgs(branchScope, branchId);
  const existing = detached ? null : txStorage.getStore();
  if (existing) {
    // Join only the identical context on the same pool; never silently switch databases.
    if (existing.mode !== mode || existing.instituteId !== instituteId || existing.pool !== pool) {
      throw new AppError('Conflicting nested transaction context.', {
        statusCode: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        isOperational: false,
      });
    }
    return fn();
  }

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('app.actor', $1, true)", [actor]);

      if (instituteId) {
        await client.query("SELECT set_config('app.institute_id', $1, true)", [instituteId]);
      } else {
        await client.query("SELECT set_config('app.institute_id', '', true)");
      }

      if (userId) {
        await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      } else {
        await client.query("SELECT set_config('app.user_id', '', true)");
      }

      await client.query("SELECT set_config('app.branch_scope', $1, true), set_config('app.branch_id', $2, true)", [
        branchScope,
        branchId,
      ]);

      const result = await txStorage.run(
        { client, pool, mode, instituteId, userId, actor, role, branchScope, branchId },
        fn,
      );

      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure when connection is already broken.
      }

      if (RETRYABLE_SQLSTATES.has(err?.code) && attempt < MAX_RETRIES) {
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
};

const assertInstituteArgs = (instituteId, actor) => {
  if (!instituteId || !UUID_REGEX.test(instituteId)) {
    throw new AppError('A valid instituteId is required for institute transactions.', {
      statusCode: 400,
      code: ERROR_CODES.TENANT_REQUIRED,
    });
  }
  if (!actor || typeof actor !== 'string') {
    throw new AppError('An authenticated actor is required.', {
      statusCode: 403,
      code: ERROR_CODES.AUDIT_ACTOR_REQUIRED,
    });
  }
};

/** Central institute transaction on the MAIN database (membership, subscription, billing, invitations). */
export const withInstituteTransaction = async ({ instituteId, actor, userId = null }, fn) => {
  assertInstituteArgs(instituteId, actor);
  return runInTransaction({ mode: 'institute', instituteId, userId, actor, role: 'edu_app' }, fn);
};

/**
 * Tenant-data transaction on the institute's routed store (main pool for SHARED, its own database for
 * DEDICATED). Fails closed with 503 when the store is unavailable; never falls back to shared.
 */
export const withRoutedInstituteTransaction = async (
  { instituteId, actor, userId = null, branchScope = '', branchId = '' },
  fn,
) => {
  assertInstituteArgs(instituteId, actor);
  const pool = await getInstitutePool(instituteId);
  return runInTransaction(
    { mode: 'institute', instituteId, userId, actor, role: 'edu_app', pool, branchScope, branchId },
    fn,
  );
};

/** Provisioning work on a specific (verified) dedicated pool, as edu_operator with an explicit actor. */
export const withPoolTransaction = async (pool, { actor }, fn) =>
  runInTransaction({ mode: 'provisioning', instituteId: null, userId: null, actor, role: 'edu_operator', pool }, fn);

/**
 * Inside an operator transaction on the main database, temporarily switches to edu_router (the only
 * role that may read/write encrypted connection strings), then switches back.
 */
export const runAsRouterRole = async (fn) => {
  const store = txStorage.getStore();
  if (!store || store.mode !== 'operator' || store.pool !== mainPool) {
    throw new AppError('Router role requires an operator transaction on the main database.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }
  await store.client.query('SET LOCAL ROLE edu_router');
  try {
    return await fn();
  } finally {
    await store.client.query(`SET LOCAL ROLE ${store.role}`);
  }
};

export const withAuthTransaction = async ({ actor = 'auth:anon', userId = null } = {}, fn) => {
  if (userId && !UUID_REGEX.test(userId)) {
    throw new AppError('Invalid userId for auth transaction.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }

  return runInTransaction({ mode: 'auth', instituteId: null, userId, actor, role: 'edu_app' }, fn);
};

/**
 * Inside an anonymous auth transaction (login/OTP), binds the user whose credentials were just verified,
 * so RLS lets the same transaction read that user's own memberships. Refuses to switch users.
 */
export const bindAuthenticatedUser = async (userId) => {
  const store = txStorage.getStore();
  if (!store || store.mode !== 'auth' || !UUID_REGEX.test(userId ?? '') || (store.userId && store.userId !== userId)) {
    throw new AppError('Cannot bind the authenticated user in this transaction.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }
  await store.client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
  store.userId = userId;
};

export const withOperatorTransaction = async (fn, { actor = 'operator:system', reason }) => {
  if (!reason || typeof reason !== 'string' || !reason.trim()) {
    throw new AppError('An explicit reason is required for operator cross-tenant transactions.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }

  return runInTransaction({ mode: 'operator', instituteId: null, userId: null, actor, role: 'edu_operator' }, fn);
};

export const withSystemTransaction = async ({ instituteId, job }, fn) => {
  if (!job || typeof job !== 'string') {
    throw new AppError('Job name is required for system transactions.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }

  return withInstituteTransaction({ instituteId, actor: `system:${job}` }, fn);
};

/**
 * Runs fn inside the caller's institute (RLS-bound edu_app) transaction on its routed tenant store.
 * ctx comes from an authenticated institute request: { instituteId, userId, branchScope, writeBranchId }.
 * A member context must carry its branch scope (fail closed); system contexts without memberId see every branch.
 */
export const withTenantContext = async (ctx, fn) => {
  if (ctx.memberId && typeof ctx.branchScope !== 'string') {
    throw new AppError('Branch scope missing from member context.', {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }
  return withRoutedInstituteTransaction(
    {
      instituteId: ctx.instituteId,
      actor: `user:${ctx.userId}`,
      userId: ctx.userId,
      branchScope: ctx.branchScope ?? '',
      branchId: ctx.writeBranchId ?? '',
    },
    fn,
  );
};

/**
 * Inside a tenant transaction, lifts the branch scope for fn (institute-wide counts such as plan limits),
 * then restores it. The institute policy still applies.
 */
export const withAllBranches = async (fn) => {
  const store = txStorage.getStore();
  if (!store || !store.branchScope) return fn();
  const saved = store.branchScope;
  await store.client.query("SELECT set_config('app.branch_scope', '', true)");
  store.branchScope = '';
  try {
    return await fn();
  } finally {
    await store.client.query("SELECT set_config('app.branch_scope', $1, true)", [saved]);
    store.branchScope = saved;
  }
};

/**
 * Reads central data (subscriptions, plans, memberships) for an institute. Uses the caller's transaction
 * when it is already on the main database (so uncommitted central rows are visible); from a dedicated
 * tenant transaction it opens a separate, explicitly detached read on the main database instead.
 */
export const readCentral = async (instituteId, fn) => {
  const store = txStorage.getStore();
  if (store && store.pool === mainPool) return fn();
  return runInTransaction(
    { mode: 'institute', instituteId, actor: 'system:central-read', role: 'edu_app', detached: true },
    fn,
  );
};

/**
 * A separate tenant-store transaction (e.g. usage counts for a report), never joined to the caller's.
 * Background work for one branch (a student import) passes that branch as scope and write branch.
 */
export const withDetachedRoutedTransaction = async (
  instituteId,
  actor,
  fn,
  { branchScope = '', branchId = '' } = {},
) => {
  assertInstituteArgs(instituteId, actor);
  const pool = await getInstitutePool(instituteId);
  return runInTransaction(
    { mode: 'institute', instituteId, actor, role: 'edu_app', pool, detached: true, branchScope, branchId },
    fn,
  );
};

/** A separate central transaction for an institute (main database), never joined to the caller's. */
export const withDetachedCentralTransaction = async (instituteId, actor, fn) => {
  assertInstituteArgs(instituteId, actor);
  return runInTransaction({ mode: 'institute', instituteId, actor, role: 'edu_app', detached: true }, fn);
};
