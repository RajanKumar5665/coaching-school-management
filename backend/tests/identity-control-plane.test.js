import { randomInt, randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne, queryRows } from '../src/database/query.js';
import { withOperatorTransaction } from '../src/database/transaction.js';
import { clearTestEmailOutbox, getTestEmailOutbox } from '../src/integrations/email/email.integration.js';
import { dispatchOutbox } from '../src/modules/outbox/outbox.service.js';
import { requireRecentOperatorAuth } from '../src/modules/operator-auth/operator-auth.middleware.js';
import { runSeed } from '../src/scripts/seed.js';
import { asOperator, call, provisionInstitute } from './helpers/institute-fixture.js';
import { OPERATOR_EMAIL, OPERATOR_PASSWORD, operatorSignIn, operatorTotpCode } from './helpers/operator-session.js';

const op = { actor: 'operator:test', reason: 'identity test setup' };
let operator;
let plans;

const passwordLogin = () =>
  request(app).post('/api/v1/operator/auth/login').send({ email: OPERATOR_EMAIL, password: OPERATOR_PASSWORD });
const verifyMfa = (challengeToken, code) =>
  request(app).post('/api/v1/operator/auth/mfa/verify').send({ challengeToken, code });
const activationTokenFor = (email) => {
  const mail = getTestEmailOutbox().findLast((m) => m.to === email && m.payload.activationUrl);
  return mail?.payload.activationUrl.split('#token=')[1];
};

const newInstitutePayload = (extra = {}) => {
  const slug = `idcp-${randomUUID().slice(0, 8)}`;
  return {
    name: 'Identity Fictional Academy',
    type: 'SCHOOL',
    ownerName: 'Fictional Invited Owner',
    ownerEmail: `${slug}@example.com`,
    ownerMobile: `8${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road',
    subscriptionPlanId: plans.GROWTH.id,
    subdomain: slug,
    ...extra,
  };
};

beforeAll(async () => {
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
  await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
  operator = await operatorSignIn();
  const list = await asOperator(operator.accessToken, 'get', '/subscriptions/plans');
  plans = Object.fromEntries(list.body.data.map((p) => [p.code, p]));
});

afterAll(disconnectDatabase);

describe('operator MFA and sessions', () => {
  it('requires a TOTP challenge after the password', async () => {
    const login = await passwordLogin();
    expect(login.body.data).toMatchObject({
      mfaRequired: true,
      challengeToken: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(login.body.data.accessToken).toBeUndefined();
  });

  it('locks a challenge after five wrong codes, even for the right code', async () => {
    const { challengeToken } = (await passwordLogin()).body.data;
    for (let i = 0; i < 5; i += 1) {
      const bad = await verifyMfa(challengeToken, '000000');
      expect(bad.body.error.code).toBe('MFA_INVALID');
    }
    const right = await verifyMfa(challengeToken, await operatorTotpCode());
    expect(right.status).toBe(401);
  });

  it('rejects a TOTP code that was already used', async () => {
    const code = await operatorTotpCode();
    const first = await verifyMfa((await passwordLogin()).body.data.challengeToken, code);
    expect(first.status).toBe(200);
    const again = await verifyMfa((await passwordLogin()).body.data.challengeToken, code);
    expect(again.status).toBe(401);
  });

  it('lets a session without MFA reach only the enrolment routes', async () => {
    const email = `mfa-less-${randomUUID().slice(0, 8)}@example.com`;
    const hash = await bcrypt.hash('Operator#Fixture1', 4);
    await withOperatorTransaction(
      () =>
        queryOne(
          `INSERT INTO edu.operator_users (email, password_hash, full_name) VALUES ($1, $2, 'Fictional Second Operator') RETURNING id`,
          [email, hash],
        ),
      op,
    );
    const login = await request(app).post('/api/v1/operator/auth/login').send({ email, password: 'Operator#Fixture1' });
    expect(login.body.data).toMatchObject({ mfaRequired: false, mfaEnrollmentRequired: true });
    const token = login.body.data.accessToken;
    expect(jwt.decode(token).amr).toEqual(['pwd']);
    const blocked = await asOperator(token, 'get', '/institutes');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MFA_REQUIRED');
    expect((await asOperator(token, 'get', '/auth/me')).status).toBe(200);
  });

  it('revokes access immediately on logout', async () => {
    const session = await operatorSignIn();
    expect((await asOperator(session.accessToken, 'get', '/institutes')).status).toBe(200);
    await request(app).post('/api/v1/operator/auth/logout').send({ refreshToken: session.refreshToken });
    const after = await asOperator(session.accessToken, 'get', '/institutes');
    expect(after.status).toBe(401);
  });

  it('lets only one of two concurrent refreshes win and revokes the family', async () => {
    const session = await operatorSignIn();
    const results = await Promise.all(
      [1, 2].map(() => request(app).post('/api/v1/operator/auth/refresh').send({ refreshToken: session.refreshToken })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    const winner = results.find((r) => r.status === 200).body.data;
    expect((await asOperator(winner.accessToken, 'get', '/institutes')).status).toBe(401);
  });

  it('re-authenticates for credential changes and the guard enforces recency', async () => {
    const session = await operatorSignIn();
    const reauth = await asOperator(session.accessToken, 'post', '/auth/reauth').send({
      password: OPERATOR_PASSWORD,
      code: await operatorTotpCode(),
    });
    expect(reauth.status, JSON.stringify(reauth.body.error)).toBe(200);
    const outcomes = [];
    requireRecentOperatorAuth({ auth: { recentlyAuthenticated: false } }, {}, (err) => outcomes.push(err?.code));
    requireRecentOperatorAuth({ auth: { recentlyAuthenticated: true } }, {}, (err) => outcomes.push(err?.code ?? 'ok'));
    expect(outcomes).toEqual(['REAUTHENTICATION_REQUIRED', 'ok']);
  });
});

describe('tenant sessions', () => {
  let client;
  beforeAll(async () => {
    client = await provisionInstitute(operator.accessToken, plans.GROWTH.id, 'tsess');
  });

  it('keeps the session audience on refresh (no escalation from the request body)', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: client.ownerEmail, password: 'Fixture#Pass2026!', portal: 'student' });
    expect(jwt.decode(login.body.data.accessToken).aud).toBe('student');
    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.data.refreshToken, portal: 'institute' });
    expect(refreshed.status).toBe(200);
    expect(jwt.decode(refreshed.body.data.accessToken).aud).toBe('student');
    const onInstitute = await call({ ...client, token: refreshed.body.data.accessToken }, 'get', '/students');
    expect(onInstitute.status).toBe(401);
  });

  it('rejects an access token as soon as its session is logged out', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: client.ownerEmail, password: 'Fixture#Pass2026!', portal: 'institute' });
    const token = login.body.data.accessToken;
    expect((await call({ ...client, token }, 'get', '/modules')).status).toBe(200);
    await request(app).post('/api/v1/auth/logout').send({ refreshToken: login.body.data.refreshToken });
    expect((await call({ ...client, token }, 'get', '/modules')).status).toBe(401);
  });

  it('serialises concurrent tenant refreshes', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: client.ownerEmail, password: 'Fixture#Pass2026!' });
    const results = await Promise.all(
      [1, 2].map(() => request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.data.refreshToken })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });
});

describe('module entitlements', () => {
  it('blocks disabled modules server-side and lets the operator enable them', async () => {
    const created = await asOperator(operator.accessToken, 'post', '/institutes').send(
      newInstitutePayload({ modules: ['academics', 'students'] }),
    );
    expect(created.status, JSON.stringify(created.body.error)).toBe(201);
    const { institute } = created.body.data;
    const owner = { instituteId: institute.id, token: null };
    const { tenantLogin } = await import('./helpers/institute-fixture.js');
    owner.token = await tenantLogin(institute.email);

    const modules = await call(owner, 'get', '/modules');
    expect(modules.body.data).toMatchObject({
      academics: 'ENABLED',
      fees: 'DISABLED',
      staff_attendance: 'DISABLED',
      website: 'COMING_SOON',
    });
    const fees = await call(owner, 'get', '/fees/structures');
    expect(fees.status).toBe(403);
    expect(fees.body.error.code).toBe('MODULE_DISABLED');
    expect((await call(owner, 'get', '/academics/standards')).status).toBe(200);

    const comingSoon = await asOperator(operator.accessToken, 'put', `/institutes/${institute.id}/modules`).send({
      modules: [{ moduleCode: 'website', state: 'ENABLED' }],
    });
    expect(comingSoon.status).toBe(409);

    const enable = await asOperator(operator.accessToken, 'put', `/institutes/${institute.id}/modules`).send({
      modules: [{ moduleCode: 'fees', state: 'ENABLED' }],
    });
    expect(enable.status).toBe(200);
    expect((await call(owner, 'get', '/fees/structures')).status).toBe(200);
  });

  it('refuses to provision with a module that is coming soon', async () => {
    const res = await asOperator(operator.accessToken, 'post', '/institutes').send(
      newInstitutePayload({ modules: ['academics', 'website'] }),
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('MODULE_DISABLED');
  });
});

describe('provisioning and invitations', () => {
  it('invites a new owner (no password) and activates them exactly once', async () => {
    clearTestEmailOutbox();
    const payload = newInstitutePayload();
    const created = await asOperator(operator.accessToken, 'post', '/institutes').send(payload);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ ownerInvitationQueued: true, provisioningStatus: 'ACTIVE' });

    const noPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: payload.ownerEmail, password: 'Anything#123' });
    expect(noPassword.status).toBe(401);

    expect((await dispatchOutbox({ limit: 500 })).delivered).toBeGreaterThan(0);
    const token = activationTokenFor(payload.ownerEmail);
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const weak = await request(app).post('/api/v1/auth/invitations/accept').send({ token, password: 'short' });
    expect(weak.status).toBe(400);

    const accepts = await Promise.all(
      [1, 2].map(() =>
        request(app).post('/api/v1/auth/invitations/accept').send({ token, password: 'Chosen#Pass2026' }),
      ),
    );
    expect(accepts.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(accepts.find((r) => r.status === 400).body.error.code).toBe('INVITATION_INVALID');

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: payload.ownerEmail, password: 'Chosen#Pass2026' });
    expect(login.status).toBe(200);
  });

  it('replaces the token on resend so the older link stops working', async () => {
    clearTestEmailOutbox();
    const payload = newInstitutePayload();
    const { institute } = (await asOperator(operator.accessToken, 'post', '/institutes').send(payload)).body.data;
    await dispatchOutbox({ limit: 500 });
    const first = activationTokenFor(payload.ownerEmail);
    expect(
      (await asOperator(operator.accessToken, 'post', `/institutes/${institute.id}/owner-invitation/resend`)).status,
    ).toBe(200);
    await dispatchOutbox({ limit: 500 });
    const second = activationTokenFor(payload.ownerEmail);
    expect(second).not.toBe(first);
    const stale = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: first, password: 'Chosen#Pass2026' });
    expect(stale.status).toBe(400);
    const fresh = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: second, password: 'Chosen#Pass2026' });
    expect(fresh.status).toBe(200);
  });

  it('returns the same institute for a repeated idempotency key and requires a verification for DEDICATED', async () => {
    const payload = newInstitutePayload({ idempotencyKey: randomUUID() });
    const first = await asOperator(operator.accessToken, 'post', '/institutes').send(payload);
    const again = await asOperator(operator.accessToken, 'post', '/institutes').send(payload);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ replayed: true, institute: { id: first.body.data.institute.id } });

    const dedicated = await asOperator(operator.accessToken, 'post', '/institutes').send(
      newInstitutePayload({ databaseMode: 'DEDICATED' }),
    );
    expect(dedicated.status).toBe(400); // verificationToken is required for DEDICATED
  });

  it('records a SHARED routing config and hides connection secrets from the operator role', async () => {
    const { institute } = (await asOperator(operator.accessToken, 'post', '/institutes').send(newInstitutePayload()))
      .body.data;
    const config = await withOperatorTransaction(
      () => queryOne(`SELECT mode, status FROM edu.institute_database_configs WHERE institute_id = $1`, [institute.id]),
      op,
    );
    expect(config).toEqual({ mode: 'SHARED', status: 'ACTIVE' });
    await expect(
      withOperatorTransaction(
        () => queryOne(`SELECT encrypted_connection_string FROM edu.institute_database_configs LIMIT 1`),
        op,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('audit log partitions', () => {
  it('stores audit rows in monthly partitions of an insert-only parent', async () => {
    const info = await withOperatorTransaction(
      async () => ({
        partitions: await queryRows(
          `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
           WHERE i.inhparent = 'edu.audit_logs'::regclass ORDER BY 1`,
        ),
        latest: await queryOne(
          `SELECT tableoid::regclass::text AS partition FROM edu.audit_logs ORDER BY created_at DESC LIMIT 1`,
        ),
      }),
      op,
    );
    const thisMonth = new Date().toISOString().slice(0, 7).replace('-', 'm');
    expect(info.partitions.map((p) => p.relname)).toContain(`audit_logs_y${thisMonth}`);
    expect(info.latest.partition).toBe(`edu.audit_logs_y${thisMonth}`);
  });
});
