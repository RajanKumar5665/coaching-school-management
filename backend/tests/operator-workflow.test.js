import { randomInt, randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { runSeed } from '../src/scripts/seed.js';
import { operatorSignIn } from './helpers/operator-session.js';

const prefix = '/api/v1/operator';
let token;

beforeAll(async () => {
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
  await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
  token = (await operatorSignIn()).accessToken;
});

afterAll(disconnectDatabase);

function call(method, path) {
  const agent = request(app);
  return agent[method](prefix + path).set('Authorization', 'Bearer ' + token);
}

it('rolls back denied provisioning and retrieves the invoice for a successful institute', async () => {
  const plans = await call('get', '/subscriptions/plans');
  expect(plans.status).toBe(200);
  const starter = plans.body.data.find(({ code }) => code === 'STARTER');
  expect(starter).toBeDefined();

  const slug = 'operator-' + randomUUID();
  const input = {
    name: 'Operator Test School',
    type: 'SCHOOL',
    ownerName: 'Test Owner',
    ownerEmail: slug + '@example.com',
    ownerMobile: '9' + String(randomInt(100000000, 1000000000)),
    address: 'Test School Campus',
    subscriptionPlanId: starter.id,
    subdomain: slug,
  };

  const denied = await call('post', '/institutes').send({ ...input, customDomain: slug + '.example.com' });
  expect(denied.status).toBe(403);
  expect(denied.body.error.code).toBe('PLAN_LIMIT_REACHED');

  const created = await call('post', '/institutes').send(input);
  expect(created.status, JSON.stringify(created.body.error)).toBe(201);
  const { institute, subscription, domains, qr } = created.body.data;
  expect(institute.code).toMatch(/^INST-/);
  expect(domains).toHaveLength(1);
  expect(qr.qrDataUrl).toMatch(/^data:image\/png;base64,/);

  const paymentPath = '/subscriptions/institutes/' + institute.id + '/payments';
  const recorded = await call('post', paymentPath).send({
    subscriptionId: subscription.id,
    amountPaise: 49900,
    provider: 'MANUAL',
  });
  expect(recorded.status, JSON.stringify(recorded.body.error)).toBe(201);
  expect(recorded.body.data.invoiceNumber).toMatch(/^PINV-/);

  const payments = await call('get', paymentPath);
  expect(payments.status).toBe(200);
  expect(payments.body.data[0].invoiceNumber).toBe(recorded.body.data.invoiceNumber);

  const overview = await call('get', '/overview');
  expect(overview.status).toBe(200);
  expect(overview.body.data.totalInstitutes).toBeGreaterThan(0);
});
