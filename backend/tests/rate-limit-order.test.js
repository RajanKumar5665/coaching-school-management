import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { disconnectDatabase } from '../src/database/pool.js';

afterAll(disconnectDatabase);

describe('coarse IP limiter runs before body parsing', () => {
  it('answers 429 to malformed JSON once the auth IP budget is spent', async () => {
    const malformed = () =>
      request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');

    const first = await malformed();
    expect(first.status).toBe(400);

    let last;
    for (let i = 0; i < 100; i += 1) {
      last = await malformed();
    }
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED');
  });
});
