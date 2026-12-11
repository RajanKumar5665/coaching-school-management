import pg from 'pg';

import { env } from '../config/env.js';
import { logger } from '../shared/logger/logger.js';

// Creates monthly audit_logs partitions 12 months ahead. Uses owner (migration) credentials: the
// runtime roles cannot run DDL. Schedule monthly; the DEFAULT partition catches anything uncovered.
const client = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
await client.connect();
try {
  const { rows } = await client.query(
    `SELECT edu.create_audit_log_partition((date_trunc('month', now()) + make_interval(months => m))::date) AS name
     FROM generate_series(0, 12) AS m`,
  );
  logger.info('Audit partitions ensured', { partitions: rows.map((r) => r.name) });
} finally {
  await client.end();
}
