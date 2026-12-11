import pg from 'pg';

import { env } from '../config/env.js';
import { logger } from '../shared/logger/logger.js';
import { assertDatabaseRole } from './assert-role.js';

const { Pool, types } = pg;

// Keep DATE columns as 'YYYY-MM-DD' strings so calendar dates never shift across timezones.
types.setTypeParser(1082, (val) => val);

// BIGINT (int8) stays a decimal string here; money columns are converted explicitly in query.js
// (safe integer -> Number, otherwise string). Never coerce int8 to Number globally.
types.setTypeParser(20, (val) => val);

// Keep NUMERIC/DECIMAL as strings to avoid floating-point precision loss.
types.setTypeParser(1700, (val) => val);

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
});

pool.on('error', (err) => {
  logger.error('Unexpected PostgreSQL pool error', { error: err });
});

export const connectDatabase = async () => {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    await assertDatabaseRole(client);
    logger.info('PostgreSQL pool connected and role verified');
  } finally {
    client.release();
  }
};

const shutdownHooks = [];

/** Lets the routing layer close dedicated pools on shutdown without pool.js importing it. */
export const registerShutdownHook = (fn) => {
  shutdownHooks.push(fn);
};

export const disconnectDatabase = async () => {
  for (const hook of shutdownHooks) await hook();
  await pool.end();
  logger.info('PostgreSQL pool closed');
};
