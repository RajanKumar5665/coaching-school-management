import { afterAll, describe, expect, it } from 'vitest';

import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne } from '../src/database/query.js';
import { toSafeIntegerOrString } from '../src/shared/utils/number.util.js';

afterAll(disconnectDatabase);

describe('int8 handling (no global Number coercion)', () => {
  it('converts only paise fields, keeping out-of-range values as exact strings', async () => {
    const row = await queryOne(
      `SELECT 5::bigint AS small_paise, 9007199254740993::bigint AS "hugePaise", 7::bigint AS plain_count`,
    );
    expect(row.small_paise).toBe(5);
    expect(row.hugePaise).toBe('9007199254740993');
    expect(row.plain_count).toBe('7');
  });

  it('helper returns numbers only for safe integers', () => {
    expect(toSafeIntegerOrString('42')).toBe(42);
    expect(toSafeIntegerOrString('9007199254740993')).toBe('9007199254740993');
    expect(toSafeIntegerOrString(null)).toBe(null);
  });
});
