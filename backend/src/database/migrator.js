import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import pg from 'pg';

import { env } from '../config/env.js';
import { logger } from '../shared/logger/logger.js';

const MIGRATION_LOCK_KEY = 918273645;
const MIGRATIONS_ROOT = path.resolve(import.meta.dirname, 'migrations');

/**
 * Two migration streams with separate history and checksum namespaces (ARCHITECTURE §3):
 * - platform: main database only. Holds the original combined history (0001-0011, never edited).
 * - tenant:   main database AND every manually created dedicated database.
 */
export const MIGRATION_STREAMS = Object.freeze({
  platform: { dir: path.join(MIGRATIONS_ROOT, 'platform'), history: 'edu.schema_migrations' },
  tenant: { dir: path.join(MIGRATIONS_ROOT, 'tenant'), history: 'edu.tenant_schema_migrations' },
});

export const MIGRATION_TARGETS = Object.freeze({
  main: ['platform', 'tenant'],
  dedicated: ['tenant'],
});

const fail = (message) => {
  throw new Error(message);
};

export const listStreamFiles = async (stream) => {
  const { dir } = MIGRATION_STREAMS[stream];
  const names = (await fs.readdir(dir)).filter((name) => name.endsWith('.sql')).sort((a, b) => a.localeCompare(b));
  const files = [];
  for (const filename of names) {
    const sql = await fs.readFile(path.join(dir, filename), 'utf8');
    files.push({ filename, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') });
  }
  return files;
};

const ensureHistoryTable = async (client, table) => {
  await client.query('CREATE SCHEMA IF NOT EXISTS edu');
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${table} (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
};

// A dedicated target must never be the main database (which carries platform history or a SHARED marker).
const assertDedicatedTarget = async (client) => {
  const { rows } = await client.query(`
    SELECT to_regclass('edu.schema_migrations') IS NOT NULL AS has_platform_history,
           to_regclass('edu.database_identity') IS NOT NULL AS has_identity`);
  if (rows[0].has_platform_history) {
    fail('Refusing to run the dedicated target against a database that holds the platform stream (main database).');
  }
  if (rows[0].has_identity) {
    const identity = await client.query('SELECT mode FROM edu.database_identity');
    if (identity.rows[0]?.mode !== 'DEDICATED') {
      fail('Refusing to run the dedicated target against a database whose identity is not DEDICATED.');
    }
  }
};

const applyStream = async (client, stream, target) => {
  const { history } = MIGRATION_STREAMS[stream];
  await ensureHistoryTable(client, history);
  const applied = new Map(
    (await client.query(`SELECT filename, checksum FROM ${history}`)).rows.map((r) => [r.filename, r.checksum]),
  );
  const executed = [];

  for (const { filename, sql, checksum } of await listStreamFiles(stream)) {
    if (applied.has(filename)) {
      if (applied.get(filename) !== checksum) {
        fail(`Checksum mismatch for applied ${stream} migration "${filename}". Never edit applied migrations.`);
      }
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('app.migration_target', $1, true)", [target]);
      await client.query(sql);
      await client.query(`INSERT INTO ${history} (filename, checksum) VALUES ($1, $2)`, [filename, checksum]);
      await client.query('COMMIT');
      executed.push(`${stream}/${filename}`);
      logger.info('Applied migration', { stream, filename });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
  return executed;
};

/**
 * Runs the streams for an explicit target using owner (migration) credentials.
 * Never invoked by the API runtime: only by src/scripts/migrate.js and tests.
 */
export const runMigrations = async ({ connectionString = env.MIGRATION_DATABASE_URL, target = 'main' } = {}) => {
  if (!MIGRATION_TARGETS[target]) fail(`Unknown migration target "${target}". Use main or dedicated.`);
  if (!connectionString) fail(`No migration connection configured for target "${target}".`);

  const client = new pg.Client({ connectionString, statement_timeout: 120_000 });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    if (target === 'dedicated') {
      await assertDedicatedTarget(client);
    }
    const executed = [];
    for (const stream of MIGRATION_TARGETS[target]) {
      executed.push(...(await applyStream(client, stream, target)));
    }
    return executed;
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch {
      // Connection already broken; the session lock is released when it closes.
    }
    await client.end();
  }
};
