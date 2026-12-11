import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne } from '../src/database/query.js';
import { withOperatorTransaction } from '../src/database/transaction.js';

// Regression guard for the 0012 backfill bug: migrations run as the table owner, and FORCE RLS hid every
// existing institute from them. After migrating, every institute must have its control-plane rows.
beforeAll(async () => {
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL, target: 'main' });
});

afterAll(disconnectDatabase);

describe('control-plane consistency', () => {
  it('gives every institute a routing config, a provisioning job and a full set of module states', async () => {
    const gaps = await withOperatorTransaction(
      () =>
        queryOne(
          `SELECT
             (SELECT COUNT(*) FROM edu.institutes i
               WHERE NOT EXISTS (SELECT 1 FROM edu.institute_database_configs c WHERE c.institute_id = i.id))::int AS no_config,
             (SELECT COUNT(*) FROM edu.institutes i
               WHERE NOT EXISTS (SELECT 1 FROM edu.provisioning_jobs j WHERE j.institute_id = i.id))::int AS no_job,
             (SELECT COUNT(*) FROM edu.institutes i CROSS JOIN edu.module_catalog m
               WHERE NOT EXISTS (SELECT 1 FROM edu.institute_module_entitlements e
                                 WHERE e.institute_id = i.id AND e.module_code = m.code))::int AS missing_modules,
             (SELECT COUNT(*) FROM edu.institutes)::int AS institutes`,
        ),
      { actor: 'operator:test', reason: 'control-plane consistency check' },
    );
    expect(gaps.institutes).toBeGreaterThan(0);
    expect(gaps).toMatchObject({ no_config: 0, no_job: 0, missing_modules: 0 });
  });
});
