import { randomInt, randomUUID } from 'node:crypto';

import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { classifyAddress, evaluateConnectionUrl } from '../src/database/connection-policy.js';
import {
  configureDatabaseManager,
  dedicatedPoolStats,
  invalidateInstituteRoute,
} from '../src/database/database-manager.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne, queryRows } from '../src/database/query.js';
import { withOperatorTransaction } from '../src/database/transaction.js';
import { reconcileProvisioning } from '../src/modules/institute/institute.service.js';
import { instituteRepository } from '../src/modules/institute/institute.repository.js';
import { getRoutingSecret, initializeDedicatedTenant } from '../src/modules/tenant-database/tenant-database.service.js';
import { runSeed } from '../src/scripts/seed.js';
import { call, provisionInstitute, tenantLogin } from './helpers/institute-fixture.js';
import { OPERATOR_PASSWORD, operatorSignIn, operatorTotpCode } from './helpers/operator-session.js';

const op = { actor: 'operator:test', reason: 'hybrid routing test' };
const OWNER_1 = env.DEDICATED_MIGRATION_DATABASE_URL;
const OWNER_2 = env.DEDICATED_MIGRATION_DATABASE_URL_2;

// Runtime (edu_api) URL for any test database: same credentials as DATABASE_URL, different database.
const runtimeUrl = (databaseName) => {
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${databaseName}`;
  return url.toString();
};
const DB1 = runtimeUrl('education_saas_dedicated_test');
const DB2 = runtimeUrl('education_saas_dedicated_test2');
const MAIN = env.DATABASE_URL;
const UNPREPARED = runtimeUrl('education_saas_unprepared_test');
const runtimePassword = decodeURIComponent(new URL(env.DATABASE_URL).password);

const withClient = async (url, fn) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
};
// Reads a dedicated database through the operator policy (FORCE RLS hides rows from the owner).
const dedicatedQuery = (url, sql, params = []) =>
  withClient(url, async (c) => {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE edu_operator');
    const { rows } = await c.query(sql, params);
    await c.query('ROLLBACK');
    return rows;
  });

let operatorToken;
let plans;

const asOp = (method, path) => {
  const agent = request(app);
  return agent[method](`/api/v1/operator${path}`).set('Authorization', `Bearer ${operatorToken}`);
};
const verify = (connectionString, extra = {}) =>
  asOp('post', '/database-connections/verify').send({ connectionString, ...extra });
const institutePayload = (extra = {}) => {
  const slug = `hyb-${randomUUID().slice(0, 8)}`;
  return {
    name: 'Hybrid Fictional Academy',
    type: 'COACHING',
    ownerName: 'Fictional Dedicated Owner',
    ownerEmail: `${slug}@example.com`,
    ownerMobile: `8${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road',
    subscriptionPlanId: plans.PROFESSIONAL.id,
    subdomain: slug,
    websiteTemplate: 'modern-coaching',
    ...extra,
  };
};
const invitationEvents = (instituteId) =>
  withOperatorTransaction(
    () =>
      queryRows(`SELECT id FROM edu.outbox_events WHERE institute_id = $1 AND event_type = 'INVITATION_ISSUE'`, [
        instituteId,
      ]),
    op,
  );

beforeAll(async () => {
  // Fresh, prepared dedicated databases on every run (owner credentials; the app never does this).
  for (const owner of [OWNER_1, OWNER_2]) {
    await withClient(owner, (c) => c.query('DROP SCHEMA IF EXISTS edu CASCADE'));
    await runMigrations({ connectionString: owner, target: 'dedicated' });
  }
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL, target: 'main' });
  await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
  operatorToken = (await operatorSignIn()).accessToken;
  const list = await asOp('get', '/subscriptions/plans');
  plans = Object.fromEntries(list.body.data.map((p) => [p.code, p]));
});

afterAll(disconnectDatabase);

describe('destination policy (unit)', () => {
  const policy = { allowedHosts: ['db.example.com'], allowedPorts: [5432], allowPrivate: false, production: true };
  it('requires verified TLS in production and allows only sslmode', () => {
    expect(evaluateConnectionUrl('postgresql://u:p@db.example.com/x', policy).reason).toBe('TLS_REQUIRED');
    expect(evaluateConnectionUrl('postgresql://u:p@db.example.com/x?sslmode=require', policy).reason).toBe(
      'TLS_REQUIRED',
    );
    expect(evaluateConnectionUrl('postgresql://u:p@db.example.com/x?sslmode=verify-full', policy).ok).toBe(true);
    expect(
      evaluateConnectionUrl('postgresql://u:p@db.example.com/x?sslmode=verify-full&options=-c%20role%3Dx', policy)
        .reason,
    ).toBe('CONNECTION_OPTION_NOT_ALLOWED');
    expect(evaluateConnectionUrl('postgresql://u:p@db.example.com:6543/x?sslmode=verify-full', policy).reason).toBe(
      'PORT_NOT_ALLOWED',
    );
  });
  it('classifies metadata, loopback and private ranges', () => {
    expect(classifyAddress('169.254.169.254')).toBe('blocked');
    expect(classifyAddress('127.0.0.1')).toBe('private');
    expect(classifyAddress('10.1.2.3')).toBe('private');
    expect(classifyAddress('::ffff:169.254.1.1')).toBe('blocked');
    expect(classifyAddress('8.8.8.8')).toBe('public');
  });
});

describe('connection verification', () => {
  it('rejects unprepared, main, privileged and disallowed targets with reason codes only', async () => {
    const cases = [
      [MAIN, 'MAIN_DATABASE_NOT_ALLOWED'],
      [UNPREPARED, 'TENANT_SCHEMA_MISSING'],
      [OWNER_1, 'PRIVILEGED_ROLE'],
      [`postgresql://edu_api:${encodeURIComponent(runtimePassword)}@169.254.169.254:5432/x`, 'DESTINATION_NOT_ALLOWED'],
      [`postgresql://edu_api:x@db.example.com:5432/x`, 'DESTINATION_NOT_ALLOWED'],
      [`${DB1}?options=-c%20role%3Dpostgres`, 'CONNECTION_OPTION_NOT_ALLOWED'],
    ];
    for (const [url, reason] of cases) {
      const res = await verify(url);
      expect(res.status, url.replace(runtimePassword, '***')).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'DATABASE_VERIFICATION_FAILED', details: { reason } });
      expect(JSON.stringify(res.body)).not.toContain(runtimePassword);
    }
  });

  it('requires a recent re-authentication', async () => {
    const session = await operatorSignIn();
    await withOperatorTransaction(
      () =>
        queryOne(
          `UPDATE edu.user_sessions SET authenticated_at = now() - interval '10 minutes'
           WHERE operator_user_id IS NOT NULL AND revoked_at IS NULL RETURNING id`,
        ),
      op,
    );
    const stale = await request(app)
      .post('/api/v1/operator/database-connections/verify')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .send({ connectionString: DB1 });
    expect(stale.body.error.code).toBe('REAUTHENTICATION_REQUIRED');
    const reauth = await request(app)
      .post('/api/v1/operator/auth/reauth')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .send({ password: OPERATOR_PASSWORD, code: await operatorTotpCode() });
    expect(reauth.status).toBe(200);
    operatorToken = reauth.body.data.accessToken;
  });
});

describe('dedicated provisioning and routing', () => {
  let shared;
  let d1;
  let d1Owner;

  beforeAll(async () => {
    shared = await provisionInstitute(operatorToken, plans.GROWTH.id, 'hybshared');
  });

  it('attaches a verified empty database once and activates only after tenant initialisation', async () => {
    const v = await verify(DB1);
    expect(v.status, JSON.stringify(v.body.error)).toBe(200);
    expect(v.body.data.status).toMatchObject({ compatible: true, purpose: 'ATTACH' });
    expect(JSON.stringify(v.body)).not.toContain(runtimePassword);

    const payload = institutePayload({ databaseMode: 'DEDICATED', verificationToken: v.body.data.verificationToken });
    const created = await asOp('post', '/institutes').send(payload);
    expect(created.status, JSON.stringify(created.body.error)).toBe(201);
    expect(created.body.data).toMatchObject({ provisioningStatus: 'ACTIVE', ownerInvitationQueued: true });
    d1 = created.body.data.institute;
    d1Owner = payload.ownerEmail;

    const [identity] = await dedicatedQuery(DB1, 'SELECT bound_institute_id FROM edu.database_identity');
    expect(identity.bound_institute_id).toBe(d1.id);
    const local = await dedicatedQuery(DB1, 'SELECT i.id, u.password_hash FROM edu.institutes i, edu.users u');
    expect(local).toEqual([{ id: d1.id, password_hash: null }]);
    expect(await invitationEvents(d1.id)).toHaveLength(1);

    const reuse = await asOp('post', '/institutes').send(
      institutePayload({ databaseMode: 'DEDICATED', verificationToken: v.body.data.verificationToken }),
    );
    expect(reuse.body.error.details.reason).toBe('VERIFICATION_EXPIRED_OR_USED');
    const again = await verify(DB1);
    expect(again.body.error.details.reason).toBe('DATABASE_NOT_EMPTY');
  });

  it('routes each institute to its own store with no cross-routing', async () => {
    await withClient(DB1, async (c) => {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE edu_operator');
      await c.query(`UPDATE edu.website_configurations SET template_key = 'minimal-academy' WHERE institute_id = $1`, [
        d1.id,
      ]);
      await c.query('COMMIT');
    });
    const d1Client = { instituteId: d1.id, token: await tenantLogin(d1Owner) };
    const d1Profile = await call(d1Client, 'get', '/profile');
    expect(d1Profile.status, JSON.stringify(d1Profile.body.error)).toBe(200);
    expect(d1Profile.body.data).toMatchObject({
      id: d1.id,
      databaseMode: 'DEDICATED',
      websiteTemplate: 'minimal-academy',
    });

    const sharedProfile = await call(shared, 'get', '/profile');
    expect(sharedProfile.body.data).toMatchObject({ id: shared.instituteId, databaseMode: 'SHARED' });

    const mainHasD1Settings = await withOperatorTransaction(
      () => queryOne(`SELECT COUNT(*)::int AS n FROM edu.website_configurations WHERE institute_id = $1`, [d1.id]),
      op,
    );
    expect(mainHasD1Settings.n).toBe(0);

    const mismatch = await call({ ...d1Client, instituteId: shared.instituteId }, 'get', '/profile');
    expect(mismatch.status).toBe(403);

    // Phase 3 modules run on the dedicated database (tenant 0006) and see only that institute's rows.
    const phase3 = await call(d1Client, 'get', '/students');
    expect(phase3.status).toBe(200);
    expect(phase3.body.data).toEqual([]);
  });

  it('fails closed on a dedicated connection without tenant context', async () => {
    const rows = await withClient(DB1, async (c) => {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE edu_app');
      const r = await c.query('SELECT COUNT(*)::int AS n FROM edu.institutes');
      await c.query('ROLLBACK');
      return r.rows[0].n;
    });
    expect(rows).toBe(0);
  });

  it('reports status without secrets and rotates credentials for the same database only', async () => {
    const status = await asOp('get', `/institutes/${d1.id}/database`);
    expect(status.body.data).toMatchObject({
      mode: 'DEDICATED',
      status: 'ACTIVE',
      healthy: true,
      credentialVersion: 1,
    });
    expect(JSON.stringify(status.body)).not.toMatch(/postgres|encrypted/i);

    const wrong = await verify(DB2, { purpose: 'ROTATE', instituteId: d1.id });
    expect(wrong.body.error.details.reason).toBe('DIFFERENT_DATABASE');

    const v = await verify(DB1, { purpose: 'ROTATE', instituteId: d1.id });
    expect(v.status, JSON.stringify(v.body.error)).toBe(200);
    const d1Client = { instituteId: d1.id, token: await tenantLogin(d1Owner) };
    const traffic = Promise.all(Array.from({ length: 8 }, () => call(d1Client, 'get', '/profile')));
    const rotated = await asOp('post', `/institutes/${d1.id}/database/rotate`).send({
      verificationToken: v.body.data.verificationToken,
    });
    expect(rotated.status, JSON.stringify(rotated.body.error)).toBe(200);
    expect(rotated.body.data.credentialVersion).toBe(2);
    expect((await traffic).map((r) => r.status)).toEqual(Array(8).fill(200));
    expect((await call(d1Client, 'get', '/profile')).status).toBe(200);

    const reverified = await asOp('post', `/institutes/${d1.id}/database/reverify`);
    expect(reverified.body.data).toMatchObject({ status: 'ACTIVE', credentialVersion: 2, healthy: true });

    const audit = await withOperatorTransaction(
      () => queryRows(`SELECT metadata::text AS m FROM edu.audit_logs WHERE institute_id = $1`, [d1.id]),
      op,
    );
    expect(audit.some((a) => a.m.includes(runtimePassword) || a.m.includes('postgres'))).toBe(false);
  });

  it('blocks a suspended dedicated institute and serves it again after activation', async () => {
    const detail = await asOp('get', `/institutes/${d1.id}`);
    const version = detail.body.data.institute.version;
    expect((await asOp('post', `/institutes/${d1.id}/suspend`).send({ version })).status).toBe(200);
    const d1Client = { instituteId: d1.id, token: await tenantLogin(d1Owner) };
    const blocked = await call(d1Client, 'get', '/profile');
    expect(blocked.body.error.code).toBe('INSTITUTE_SUSPENDED');
    expect((await asOp('post', `/institutes/${d1.id}/activate`).send({ version: version + 1 })).status).toBe(200);
    expect((await call(d1Client, 'get', '/profile')).status).toBe(200);
  });

  describe('failure, retry and reconciliation (second dedicated database)', () => {
    let d2;
    let d2Owner;

    it('records PROVISIONING_FAILED without activating or inviting', async () => {
      const v = await verify(DB2);
      expect(v.status, JSON.stringify(v.body.error)).toBe(200);
      // Break the prepared database after verification (owner action) so tenant initialisation fails.
      await withClient(OWNER_2, (c) =>
        c.query('ALTER TABLE edu.website_configurations RENAME TO website_configurations_moved'),
      );
      const payload = institutePayload({ databaseMode: 'DEDICATED', verificationToken: v.body.data.verificationToken });
      const created = await asOp('post', '/institutes').send(payload);
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        provisioningStatus: 'PROVISIONING_FAILED',
        ownerInvitationQueued: false,
      });
      expect(created.body.data.lastErrorCode).toMatch(/^[A-Z0-9_]{3,100}$/); // sanitized code, never driver text
      d2 = created.body.data.institute;
      d2Owner = payload.ownerEmail;

      expect(await invitationEvents(d2.id)).toHaveLength(0);
      const [identity] = await dedicatedQuery(DB2, 'SELECT bound_institute_id FROM edu.database_identity');
      expect(identity.bound_institute_id).toBeNull(); // claim rolled back with the failed initialisation

      const ownerClient = { instituteId: d2.id, token: await tenantLogin(d2Owner) };
      expect((await call(ownerClient, 'get', '/profile')).body.error.code).toBe('TENANT_DATABASE_UNAVAILABLE');

      const retryWhileBroken = await asOp('post', `/institutes/${d2.id}/provisioning/retry`);
      expect(retryWhileBroken.body.data).toMatchObject({ status: 'PROVISIONING_FAILED', job: { attempts: 2 } });
    });

    it('reconciles a tenant commit that was never activated centrally, exactly once', async () => {
      await withClient(OWNER_2, (c) =>
        c.query('ALTER TABLE edu.website_configurations_moved RENAME TO website_configurations'),
      );
      // Simulate a crash after the tenant transaction committed but before central activation:
      // run only stage 2 (tenant initialisation), leaving the central job/institute un-activated.
      const { seed, config } = await withOperatorTransaction(
        async () => ({ seed: await instituteRepository.loadTenantSeed(d2.id), config: await getRoutingSecret(d2.id) }),
        op,
      );
      await initializeDedicatedTenant({
        instituteId: d2.id,
        databaseIdentity: config.database_identity,
        institute: seed.institute,
        roles: seed.roles,
        members: seed.members,
        settings: { templateKey: 'classic-school', contactInfo: {} },
      });
      const [bound] = await dedicatedQuery(DB2, 'SELECT bound_institute_id FROM edu.database_identity');
      expect(bound.bound_institute_id).toBe(d2.id);
      expect(await invitationEvents(d2.id)).toHaveLength(0);
      await withOperatorTransaction(
        () =>
          queryOne(
            `UPDATE edu.provisioning_jobs SET status = 'PROVISIONING', updated_at = now() - interval '10 minutes'
             WHERE institute_id = $1 RETURNING id`,
            [d2.id],
          ),
        op,
      );
      const resumed = await reconcileProvisioning({ olderThanSeconds: 60 });
      expect(resumed.find((r) => r.instituteId === d2.id)).toMatchObject({ status: 'ACTIVE' });
      expect(await invitationEvents(d2.id)).toHaveLength(1);

      // Re-running tenant initialisation and the retry endpoint are both harmless now.
      const done = await asOp('post', `/institutes/${d2.id}/provisioning/retry`);
      expect(done.status).toBe(409);
      expect(
        (await reconcileProvisioning({ olderThanSeconds: 0 })).find((r) => r.instituteId === d2.id),
      ).toBeUndefined();
      expect(await invitationEvents(d2.id)).toHaveLength(1);
      const [identity] = await dedicatedQuery(DB2, 'SELECT bound_institute_id FROM edu.database_identity');
      expect(identity.bound_institute_id).toBe(d2.id);
    });

    it('never falls back to shared when a dedicated database is unreachable', async () => {
      const ownerClient = { instituteId: d2.id, token: await tenantLogin(d2Owner) };
      expect((await call(ownerClient, 'get', '/profile')).status).toBe(200);
      await withClient(OWNER_2, (c) =>
        c.query('REVOKE CONNECT ON DATABASE education_saas_dedicated_test2 FROM edu_api'),
      );
      invalidateInstituteRoute(d2.id);
      try {
        const down = await call(ownerClient, 'get', '/profile');
        expect(down.status).toBe(503);
        expect(down.body.error.code).toBe('TENANT_DATABASE_UNAVAILABLE');
        expect(JSON.stringify(down.body)).not.toContain('education_saas');
      } finally {
        await withClient(OWNER_2, (c) =>
          c.query('GRANT CONNECT ON DATABASE education_saas_dedicated_test2 TO edu_api'),
        );
        invalidateInstituteRoute(d2.id);
      }
      expect((await call(ownerClient, 'get', '/profile')).status).toBe(200);
    });

    it('keeps the number of dedicated pools within the configured bound', async () => {
      configureDatabaseManager({ maxPools: 1 });
      try {
        const c1 = { instituteId: d1.id, token: await tenantLogin(d1Owner) };
        const c2 = { instituteId: d2.id, token: await tenantLogin(d2Owner) };
        expect((await call(c1, 'get', '/profile')).status).toBe(200);
        expect((await call(c2, 'get', '/profile')).status).toBe(200);
        expect(dedicatedPoolStats()).toEqual({ pools: 1, maxPools: 1 });
        expect((await call(c1, 'get', '/profile')).status).toBe(200);
      } finally {
        configureDatabaseManager({ maxPools: env.DEDICATED_POOL_MAX_POOLS });
      }
    });
  });
});

describe('parallel duplicate provisioning', () => {
  it('creates one institute for concurrent requests with the same idempotency key', async () => {
    const payload = institutePayload({ idempotencyKey: randomUUID() });
    const results = await Promise.all([1, 2, 3].map(() => asOp('post', '/institutes').send(payload)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBeLessThanOrEqual(201);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => [200, 201, 409].includes(s))).toBe(true);
    const count = await withOperatorTransaction(
      () => queryOne(`SELECT COUNT(*)::int AS n FROM edu.institutes WHERE slug = $1`, [payload.subdomain]),
      op,
    );
    expect(count.n).toBe(1);
  });
});
