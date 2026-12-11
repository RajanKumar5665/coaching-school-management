import pg from 'pg';

import { assertDatabaseRole } from './assert-role.js';
import { listStreamFiles } from './migrator.js';

/**
 * Read-only check of a tenant database: the tenant stream history must match this build's files
 * exactly (same filenames, same checksums, nothing missing or unknown), and the identity marker
 * must be present. Never migrates or repairs anything (ARCHITECTURE §3, step 4).
 * Returns a sanitized status object; never echoes the connection string.
 */
export const inspectTenantSchema = async (client) => {
  const expected = await listStreamFiles('tenant');
  const present = await client.query(`
    SELECT to_regclass('edu.tenant_schema_migrations') IS NOT NULL AS has_history,
           to_regclass('edu.database_identity') IS NOT NULL AS has_identity,
           to_regclass('edu.schema_migrations') IS NOT NULL AS has_platform_history`);
  const { has_history: hasHistory, has_identity: hasIdentity, has_platform_history: hasPlatform } = present.rows[0];
  if (!hasHistory || !hasIdentity) {
    return { compatible: false, reason: 'TENANT_SCHEMA_MISSING', schemaVersion: null, identity: null };
  }

  const applied = (await client.query('SELECT filename, checksum FROM edu.tenant_schema_migrations ORDER BY filename'))
    .rows;
  const appliedMap = new Map(applied.map((r) => [r.filename, r.checksum]));
  const missing = expected.filter((f) => !appliedMap.has(f.filename)).map((f) => f.filename);
  const mismatched = expected.filter((f) => appliedMap.has(f.filename) && appliedMap.get(f.filename) !== f.checksum);
  const unknown = applied.filter((r) => !expected.some((f) => f.filename === r.filename));
  const identity = (await client.query('SELECT database_id, mode, bound_institute_id FROM edu.database_identity'))
    .rows[0];

  let reason = null;
  if (mismatched.length > 0) reason = 'TENANT_SCHEMA_CHECKSUM_MISMATCH';
  else if (unknown.length > 0) reason = 'TENANT_SCHEMA_NEWER_THAN_APPLICATION';
  else if (missing.length > 0) reason = 'TENANT_SCHEMA_OUTDATED';

  return {
    compatible: reason === null,
    reason,
    schemaVersion: applied.at(-1)?.filename ?? null,
    identity: identity
      ? {
          databaseId: identity.database_id,
          mode: identity.mode,
          bound: identity.bound_institute_id !== null,
          holdsPlatformStream: hasPlatform,
        }
      : null,
  };
};

/**
 * Runtime-role inspection: runs inspectTenantSchema as edu_app inside a read-only transaction so a
 * login role (e.g. edu_api) can check compatibility without any extra privilege of its own.
 */
export const inspectAsRuntime = async (client) => {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query('SET LOCAL ROLE edu_app');
    const status = await inspectTenantSchema(client);
    const identity = status.identity
      ? (await client.query('SELECT database_id, bound_institute_id FROM edu.database_identity')).rows[0]
      : null;
    return {
      ...status,
      databaseId: identity?.database_id ?? null,
      boundInstituteId: identity?.bound_institute_id ?? null,
    };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
  }
};

/** Opens a short-lived client with finite timeouts, inspects, and always closes it. */
export const inspectTenantDatabase = async (connectionString) => {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
  await client.connect();
  try {
    return await inspectTenantSchema(client);
  } finally {
    await client.end();
  }
};

/**
 * Read-only inspection of a candidate dedicated database (Operator verification, ARCHITECTURE §3 step 4).
 * config is a pinned pg config from connection-policy.js. Returns { ok, reason?, identity?, schemaVersion? }
 * with reason codes only: never migrates, repairs or echoes credentials.
 */
export const inspectCandidateDatabase = async (config) => {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
  try {
    await client.connect();
  } catch {
    return { ok: false, reason: 'UNREACHABLE' };
  }
  try {
    try {
      await assertDatabaseRole(client);
    } catch {
      return { ok: false, reason: 'PRIVILEGED_ROLE' };
    }
    const grants = await client.query(`
      SELECT pg_has_role(current_user, 'edu_app', 'MEMBER') AS can_act_as_app,
             pg_has_role(current_user, (SELECT datdba FROM pg_database WHERE datname = current_database()), 'MEMBER') AS can_act_as_owner`);
    if (!grants.rows[0].can_act_as_app || grants.rows[0].can_act_as_owner)
      return { ok: false, reason: 'ROLE_NOT_PERMITTED' };

    const status = await inspectAsRuntime(client);
    if (!status.compatible) return { ok: false, reason: status.reason };
    if (status.identity.mode !== 'DEDICATED' || status.identity.holdsPlatformStream) {
      return { ok: false, reason: 'MAIN_DATABASE_NOT_ALLOWED' };
    }
    // Count through the operator policy (RLS would hide rows from a context-free runtime role).
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE edu_operator');
    const local = await client.query('SELECT COUNT(*)::int AS n FROM edu.institutes');
    await client.query('ROLLBACK');
    return {
      ok: true,
      schemaVersion: status.schemaVersion,
      identity: {
        databaseId: status.databaseId,
        boundInstituteId: status.boundInstituteId,
        localInstitutes: local.rows[0].n,
      },
    };
  } catch {
    return { ok: false, reason: 'INSPECTION_FAILED' };
  } finally {
    await client.end().catch(() => {});
  }
};
