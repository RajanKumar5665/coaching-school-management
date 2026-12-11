import { toAppError } from '../shared/errors/to-app-error.js';
import { PAISE_FIELD, toSafeIntegerOrString } from '../shared/utils/number.util.js';
import { logger } from '../shared/logger/logger.js';
import { pool } from './pool.js';
import { getTransactionClient } from './transaction.js';

const INT8_OID = 20;

// Explicit money conversion at the single SQL boundary: only int8 fields named *_paise / *Paise.
const convertPaiseFields = (result) => {
  const moneyFields = (result.fields || [])
    .filter((f) => f.dataTypeID === INT8_OID && PAISE_FIELD.test(f.name))
    .map((f) => f.name);
  if (moneyFields.length === 0) return result;
  for (const row of result.rows) {
    for (const name of moneyFields) {
      row[name] = toSafeIntegerOrString(row[name]);
    }
  }
  return result;
};

export const query = async (text, params = []) => {
  const client = getTransactionClient() || pool;
  const startedAt = Date.now();
  try {
    const result = await client.query(text, params);
    const durationMs = Date.now() - startedAt;
    if (durationMs > 500) {
      logger.warn('Slow SQL query detected', { durationMs });
    }
    return convertPaiseFields(result);
  } catch (err) {
    logger.debug('PostgreSQL query error', { code: err?.code, detail: err?.constraint });
    throw toAppError(err);
  }
};

export const queryOne = async (text, params = []) => {
  const result = await query(text, params);
  return result.rows[0] || null;
};

export const queryRows = async (text, params = []) => {
  const result = await query(text, params);
  return result.rows;
};
