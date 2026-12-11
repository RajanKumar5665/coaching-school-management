import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { assertDatabaseRole } from '../src/database/assert-role.js';
import { disconnectDatabase, pool } from '../src/database/pool.js';
import { REDACTED_KEYS, redactValue } from '../src/shared/logger/logger.js';

describe('Security Headers, Log Redaction & DB Role Guard', () => {
  afterAll(async () => {
    await disconnectDatabase();
  });

  it('sends all mandatory §22.1 security headers and omits X-Powered-By', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
    );
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains; preload');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-xss-protection']).toBe('0');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    expect(res.headers['cache-control']).toBe('no-store, no-cache, must-revalidate, private');
    expect(res.headers['pragma']).toBe('no-cache');
    expect(res.headers['expires']).toBe('0');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('redacts every sensitive credential key and strips CR/LF in logs', () => {
    const sample = {
      message: 'line1\r\nline2',
      nested: {},
    };
    for (const key of REDACTED_KEYS) {
      sample.nested[key] = 'sensitive-secret-value';
    }

    const sanitized = redactValue(sample);
    expect(sanitized.message).toBe('line1 line2');
    for (const key of REDACTED_KEYS) {
      expect(sanitized.nested[key]).toBe('[REDACTED]');
    }
  });

  it('passes assertDatabaseRole for edu_api and rejects table owner edu_owner', async () => {
    const apiClient = await pool.connect();
    try {
      await expect(assertDatabaseRole(apiClient)).resolves.toBeUndefined();
    } finally {
      apiClient.release();
    }

    const ownerClient = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
    await ownerClient.connect();
    try {
      await expect(assertDatabaseRole(ownerClient)).rejects.toThrow(/owns tables in schema "edu"/);
    } finally {
      await ownerClient.end();
    }
  });
});
