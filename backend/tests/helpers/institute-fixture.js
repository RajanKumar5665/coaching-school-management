import { randomInt, randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import pg from 'pg';
import request from 'supertest';
import { expect } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { queryOne } from '../../src/database/query.js';
import { withOperatorTransaction } from '../../src/database/transaction.js';
import { operatorSignIn } from './operator-session.js';

export const TEST_PASSWORD = 'Fixture#Pass2026!';
const op = { reason: 'test fixture setup', actor: 'operator:test' };

export const operatorLogin = async () => (await operatorSignIn()).accessToken;

export const asOperator = (token, method, path) =>
  request(app)[method](`/api/v1/operator${path}`).set('Authorization', `Bearer ${token}`);

export const setPassword = async (email) => {
  const hash = await bcrypt.hash(TEST_PASSWORD, 4);
  await withOperatorTransaction(
    () => queryOne(`UPDATE edu.users SET password_hash = $1 WHERE email = $2`, [hash, email]),
    op,
  );
};

export const tenantLogin = async (email) => {
  await setPassword(email);
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: TEST_PASSWORD, portal: 'institute' });
  expect(login.status, JSON.stringify(login.body.error)).toBe(200);
  return login.body.data.accessToken;
};

/** Provisions a fictional institute on the given plan and returns an owner client. */
export const provisionInstitute = async (operatorToken, planId, label = 'fixture', type = 'SCHOOL') => {
  const slug = `${label}-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${slug}@example.com`;
  const created = await asOperator(operatorToken, 'post', '/institutes').send({
    name: `${label} Fictional Academy`,
    type,
    ownerName: `Fictional ${label} Owner`,
    ownerEmail,
    ownerMobile: `8${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road',
    subscriptionPlanId: planId,
    subdomain: slug,
  });
  expect(created.status, JSON.stringify(created.body.error)).toBe(201);
  const { institute, subscription } = created.body.data;
  const token = await tenantLogin(ownerEmail);
  return { instituteId: institute.id, subscriptionId: subscription.id, token, ownerEmail };
};

/** Request helper bound to a tenant client: call(client, 'post', '/students').send(...) */
export const call = (client, method, path) => {
  const agent = request(app);
  return agent[method](`/api/v1/institute${path}`)
    .set('Authorization', `Bearer ${client.token}`)
    .set('X-Institute-Id', client.instituteId);
};

export const runAsOperator = (fn) => withOperatorTransaction(fn, op);

/**
 * Provisions a fictional DEDICATED institute on a freshly prepared database (owner URL from .env.test):
 * reset + tenant migrations (operator's manual steps), verify the runtime URL, then create.
 */
export const provisionDedicatedInstitute = async (operatorToken, planId, label, ownerUrl, type = 'SCHOOL') => {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    await owner.query('DROP SCHEMA IF EXISTS edu CASCADE');
  } finally {
    await owner.end();
  }
  await runMigrations({ connectionString: ownerUrl, target: 'dedicated' });
  const runtime = new URL(env.DATABASE_URL);
  runtime.pathname = new URL(ownerUrl).pathname;
  const verified = await asOperator(operatorToken, 'post', '/database-connections/verify').send({
    connectionString: runtime.toString(),
  });
  expect(verified.status, JSON.stringify(verified.body.error)).toBe(200);

  const slug = `${label}-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${slug}@example.com`;
  const created = await asOperator(operatorToken, 'post', '/institutes').send({
    name: `${label} Fictional Dedicated Academy`,
    type,
    ownerName: `Fictional ${label} Owner`,
    ownerEmail,
    ownerMobile: `8${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road',
    subscriptionPlanId: planId,
    subdomain: slug,
    databaseMode: 'DEDICATED',
    verificationToken: verified.body.data.verificationToken,
  });
  expect(created.status, JSON.stringify(created.body.error)).toBe(201);
  expect(created.body.data.provisioningStatus).toBe('ACTIVE');
  const { institute, subscription } = created.body.data;
  const token = await tenantLogin(ownerEmail);
  return { instituteId: institute.id, subscriptionId: subscription.id, token, ownerEmail };
};
