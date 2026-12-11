import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { env } from '../src/config/env.js';
import { assertDatabaseRole } from '../src/database/assert-role.js';
import { runMigrations } from '../src/database/migrator.js';
import { inspectTenantDatabase } from '../src/database/schema-validator.js';

// Phase 0 exit gate: both streams on the main test DB, tenant stream only on the dedicated test DB,
// each with its own (owner) migration credentials. The runtime role passes the guard on both.
const MAIN = env.MIGRATION_DATABASE_URL;
const DEDICATED = env.DEDICATED_MIGRATION_DATABASE_URL;

const withClient = async (connectionString, fn) => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
};

// The runtime role (edu_api, from DATABASE_URL) pointed at the dedicated database.
const runtimeUrlFor = (databaseUrl) => {
  const url = new URL(env.DATABASE_URL);
  url.pathname = new URL(databaseUrl).pathname;
  return url.toString();
};

describe('migration streams', () => {
  beforeAll(async () => {
    expect(DEDICATED, 'DEDICATED_MIGRATION_DATABASE_URL must be set in .env.test').toBeTruthy();
    // Start from a freshly prepared dedicated database (other suites bind it to an institute).
    await withClient(DEDICATED, (c) => c.query('DROP SCHEMA IF EXISTS edu CASCADE'));
    await runMigrations({ connectionString: MAIN, target: 'main' });
    await runMigrations({ connectionString: DEDICATED, target: 'dedicated' });
  });

  it('is idempotent on both targets', async () => {
    expect(await runMigrations({ connectionString: MAIN, target: 'main' })).toEqual([]);
    expect(await runMigrations({ connectionString: DEDICATED, target: 'dedicated' })).toEqual([]);
  });

  it('marks the main database SHARED and keeps both histories there', async () => {
    const status = await inspectTenantDatabase(MAIN);
    expect(status).toMatchObject({ compatible: true, reason: null });
    expect(status.identity).toMatchObject({ mode: 'SHARED', bound: false, holdsPlatformStream: true });
  });

  it('gives the dedicated database only the tenant stream and an unbound DEDICATED identity', async () => {
    const status = await inspectTenantDatabase(DEDICATED);
    expect(status).toMatchObject({ compatible: true, schemaVersion: expect.stringMatching(/^\d{4}_/) });
    expect(status.identity).toMatchObject({ mode: 'DEDICATED', bound: false, holdsPlatformStream: false });
    const tables = await withClient(DEDICATED, (c) =>
      c.query(`SELECT to_regclass('edu.schema_migrations') AS platform, to_regclass('edu.students') AS students`),
    );
    // Tenant tables (tenant 0006) but never the platform stream's history.
    expect(tables.rows[0]).toEqual({ platform: null, students: 'edu.students' });
  });

  it('refuses to treat the main database as a dedicated target', async () => {
    await expect(runMigrations({ connectionString: MAIN, target: 'dedicated' })).rejects.toThrow(/main database/);
  });

  it('keeps the database identity immutable', async () => {
    await expect(
      withClient(DEDICATED, (c) => c.query(`UPDATE edu.database_identity SET mode = 'SHARED'`)),
    ).rejects.toMatchObject({ code: 'ED001' });
    await expect(withClient(DEDICATED, (c) => c.query('DELETE FROM edu.database_identity'))).rejects.toMatchObject({
      code: 'ED001',
    });
  });

  it('detects a tampered tenant history and refuses to migrate over it', async () => {
    const original = await withClient(DEDICATED, (c) =>
      c.query('SELECT filename, checksum FROM edu.tenant_schema_migrations ORDER BY filename LIMIT 1'),
    );
    const { filename, checksum } = original.rows[0];
    await withClient(DEDICATED, (c) =>
      c.query('UPDATE edu.tenant_schema_migrations SET checksum = $2 WHERE filename = $1', [filename, '0'.repeat(64)]),
    );
    try {
      expect((await inspectTenantDatabase(DEDICATED)).reason).toBe('TENANT_SCHEMA_CHECKSUM_MISMATCH');
      await expect(runMigrations({ connectionString: DEDICATED, target: 'dedicated' })).rejects.toThrow(
        /Checksum mismatch/,
      );
    } finally {
      await withClient(DEDICATED, (c) =>
        c.query('UPDATE edu.tenant_schema_migrations SET checksum = $2 WHERE filename = $1', [filename, checksum]),
      );
    }
    expect((await inspectTenantDatabase(DEDICATED)).compatible).toBe(true);
  });

  it('accepts the runtime role and rejects the owner on the dedicated database', async () => {
    await withClient(runtimeUrlFor(DEDICATED), (c) => expect(assertDatabaseRole(c)).resolves.toBeUndefined());
    await withClient(DEDICATED, (c) => expect(assertDatabaseRole(c)).rejects.toThrow(/owns tables in schema "edu"/));
  });
});
