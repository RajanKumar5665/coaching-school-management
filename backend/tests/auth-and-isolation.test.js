import bcrypt from 'bcryptjs';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase, pool } from '../src/database/pool.js';
import { queryOne, queryRows } from '../src/database/query.js';
import { withInstituteTransaction, withOperatorTransaction } from '../src/database/transaction.js';
import { clearTestSmsOutbox, getTestSmsOutbox } from '../src/integrations/sms/sms.integration.js';
import { runSeed } from '../src/scripts/seed.js';
import { registerSharedControlPlane } from './helpers/control-plane.js';
import { operatorSignIn } from './helpers/operator-session.js';

describe('Phase 1 Auth, Multi-Portal Audience, OTP Lockout & 3-Layer RLS Isolation', () => {
  const runId = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const ownerOneEmail = `owner.one.${runId}@oakridge-academy.example`;
  const ownerTwoEmail = `owner.two.${runId}@maple-coaching.example`;
  const ownerOnePhone = `8${String(Date.now()).slice(-9)}`;
  const ownerTwoPhone = `7${String(Date.now()).slice(-9)}`;
  let inst1Id;
  let inst2Id;
  let instSuspendedId;
  let ownerUserId;
  let otherUserId;

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });

    // Reset OTP/session transient tables and test-specific phone numbers via edu_owner.
    const setupClient = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
    await setupClient.connect();
    try {
      await setupClient.query(`TRUNCATE edu.user_sessions, edu.otp_challenges`);
      await setupClient.query(`DELETE FROM edu.users WHERE phone IN ('9123456780', '9123456789')`);
    } finally {
      await setupClient.end();
    }

    const passHash = await bcrypt.hash('Owner#2026!', 4);
    await withOperatorTransaction(
      async () => {
        const u1 = await queryOne(
          `INSERT INTO edu.users (email, phone, password_hash, full_name)
           VALUES ($1, $2, $3, 'Fictional Owner One')
           RETURNING id`,
          [ownerOneEmail, ownerOnePhone, passHash],
        );
        ownerUserId = u1.id;

        const u2 = await queryOne(
          `INSERT INTO edu.users (email, phone, password_hash, full_name)
           VALUES ($1, $2, $3, 'Fictional Owner Two')
           RETURNING id`,
          [ownerTwoEmail, ownerTwoPhone, passHash],
        );
        otherUserId = u2.id;

        const i1 = await queryOne(
          `INSERT INTO edu.institutes (name, slug, type, status)
           VALUES ('Oakridge Fictional Academy', $1, 'SCHOOL', 'ACTIVE')
           RETURNING id`,
          [`oakridge-${runId}`],
        );
        inst1Id = i1.id;

        const i2 = await queryOne(
          `INSERT INTO edu.institutes (name, slug, type, status)
           VALUES ('Maple Fictional Coaching', $1, 'COACHING', 'ACTIVE')
           RETURNING id`,
          [`maple-${runId}`],
        );
        inst2Id = i2.id;

        const i3 = await queryOne(
          `INSERT INTO edu.institutes (name, slug, type, status)
           VALUES ('Cedar Suspended School', $1, 'SCHOOL', 'SUSPENDED')
           RETURNING id`,
          [`cedar-${runId}`],
        );
        instSuspendedId = i3.id;
        for (const id of [inst1Id, inst2Id, instSuspendedId]) await registerSharedControlPlane(id);

        await queryOne(
          `INSERT INTO edu.institute_settings (institute_id, timezone) VALUES ($1, 'Asia/Kolkata'), ($2, 'Asia/Kolkata')`,
          [inst1Id, inst2Id],
        );

        const ownerRole = await queryOne(`SELECT id FROM edu.roles WHERE code = 'INSTITUTE_OWNER'`);

        await queryOne(
          `INSERT INTO edu.institute_members (institute_id, user_id, role_id)
           VALUES ($1, $2, $4), ($3, $5, $4), ($6, $2, $4)`,
          [inst1Id, ownerUserId, inst2Id, ownerRole.id, otherUserId, instSuspendedId],
        );
      },
      { actor: 'operator:test-setup', reason: 'seed Phase 1 test fixtures' },
    );
  });

  beforeEach(() => {
    clearTestSmsOutbox();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it('isolates operator and tenant JWT audiences across portals', async () => {
    const opLogin = { body: { data: await operatorSignIn() } };
    expect(opLogin.body.data.operator.passwordHash).toBeUndefined();
    expect(opLogin.body.data.operator.mfaSecretEncrypted).toBeUndefined();

    const opMe = await request(app)
      .get('/api/v1/operator/auth/me')
      .set('Authorization', `Bearer ${opLogin.body.data.accessToken}`);
    expect(opMe.status).toBe(200);

    // Operator token must NOT authenticate on tenant routes.
    const opOnTenant = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${opLogin.body.data.accessToken}`);
    expect(opOnTenant.status).toBe(401);

    const tenantLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: ownerOneEmail, password: 'Owner#2026!', portal: 'institute' });
    expect(tenantLogin.status).toBe(200);
    expect(tenantLogin.body.data.user.passwordHash).toBeUndefined();
    // Login lists the user's own memberships (and only theirs): the portal's institute picker needs them.
    const memberInstitutes = tenantLogin.body.data.memberships.map((m) => m.institute_id).sort();
    expect(memberInstitutes).toEqual([inst1Id, instSuspendedId].sort());
    expect(memberInstitutes).not.toContain(inst2Id);
    expect(tenantLogin.body.data.memberships.every((m) => m.role_code === 'INSTITUTE_OWNER')).toBe(true);

    // Tenant token must NOT authenticate on operator routes.
    const tenantOnOp = await request(app)
      .get('/api/v1/operator/auth/me')
      .set('Authorization', `Bearer ${tenantLogin.body.data.accessToken}`);
    expect(tenantOnOp.status).toBe(401);
  });

  it('rotates refresh tokens and revokes entire family on replay', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: ownerOneEmail, password: 'Owner#2026!' });
    const firstRefresh = loginRes.body.data.refreshToken;

    const refreshRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: firstRefresh });
    expect(refreshRes.status).toBe(200);
    const secondRefresh = refreshRes.body.data.refreshToken;
    expect(secondRefresh).not.toBe(firstRefresh);

    // Replay the already-used first refresh token -> must revoke the whole family.
    const replayRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: firstRefresh });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error.code).toBe('TOKEN_REPLAY_DETECTED');

    // Now even the newer token in the same family must be rejected.
    const afterRevoke = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: secondRefresh });
    expect(afterRevoke.status).toBe(401);
  });

  it('enforces claim-before-compare OTP attempt lockout and registers/logs in via OTP', async () => {
    const reqBad = await request(app)
      .post('/api/v1/auth/otp/request')
      .send({ phone: '9123456780', purpose: 'REGISTER' });
    expect(reqBad.status).toBe(200);
    const challengeId = reqBad.body.data.challengeId;

    // Exhaust 5 bad attempts concurrently/sequentially.
    for (let i = 0; i < 5; i += 1) {
      const badVerify = await request(app)
        .post('/api/v1/auth/otp/verify')
        .send({ challengeId, phone: '9123456780', otp: '000000' });
      expect(badVerify.status).toBe(401);
    }

    // 6th attempt even with real OTP must fail as OTP_LOCKED.
    const outboxMsg = getTestSmsOutbox()[0].message;
    const realOtp = outboxMsg.match(/(\d{6})/)[1];
    const lockedRes = await request(app)
      .post('/api/v1/auth/otp/verify')
      .send({ challengeId, phone: '9123456780', otp: realOtp });
    expect(lockedRes.status).toBe(401);
    expect(lockedRes.body.error.code).toBe('OTP_LOCKED');

    // Valid registration OTP flow.
    clearTestSmsOutbox();
    const reqGood = await request(app)
      .post('/api/v1/auth/otp/request')
      .send({ phone: '9123456789', purpose: 'REGISTER' });
    const goodChallengeId = reqGood.body.data.challengeId;
    const goodOtp = getTestSmsOutbox()[0].message.match(/(\d{6})/)[1];

    const verifyGood = await request(app).post('/api/v1/auth/otp/verify').send({
      challengeId: goodChallengeId,
      phone: '9123456789',
      otp: goodOtp,
      fullName: 'Fictional Student',
      portal: 'student',
    });
    expect(verifyGood.status).toBe(200);
    expect(verifyGood.body.data.user.phone).toBe('9123456789');
  });

  it('enforces tenant access control, suspended institute guard, and PostgreSQL FORCE RLS', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: ownerOneEmail, password: 'Owner#2026!', portal: 'institute' });
    const token = loginRes.body.data.accessToken;

    // Allowed institute
    const okCtx = await request(app)
      .get('/api/v1/auth/institute-context')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Institute-Id', inst1Id);
    expect(okCtx.status).toBe(200);
    expect(okCtx.body.data.context.instituteId).toBe(inst1Id);
    expect(okCtx.body.data.context.roleCode).toBe('INSTITUTE_OWNER');

    // Cross-institute access denied
    const crossCtx = await request(app)
      .get('/api/v1/auth/institute-context')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Institute-Id', inst2Id);
    expect(crossCtx.status).toBe(403);
    expect(crossCtx.body.error.code).toBe('TENANT_ACCESS_DENIED');

    // Suspended institute denied
    const suspendedCtx = await request(app)
      .get('/api/v1/auth/institute-context')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Institute-Id', instSuspendedId);
    expect(suspendedCtx.status).toBe(403);
    expect(suspendedCtx.body.error.code).toBe('INSTITUTE_SUSPENDED');

    // Direct SQL query inside Institute 1 transaction sees ONLY Institute 1 rows (RLS enforced even without WHERE).
    const rows = await withInstituteTransaction({ instituteId: inst1Id, actor: `user:${ownerUserId}` }, async () =>
      queryRows(`SELECT institute_id FROM edu.institute_settings`),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].institute_id).toBe(inst1Id);
  });

  it('enforces insert-only audit logs and requires app.actor context', async () => {
    // Missing actor fails in DB via trigger (SQLSTATE ED005 -> AUDIT_ACTOR_REQUIRED).
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE edu_operator');
      await expect(
        client.query(`INSERT INTO edu.audit_logs (actor, action, resource_type) VALUES ('x', 'TEST', 'test')`),
      ).rejects.toMatchObject({ code: 'ED005' });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    // Valid audit insert + privilege denial for edu_operator (FORBIDDEN) + trigger immutability for owner (ED001).
    let insertedAuditId;
    await withOperatorTransaction(
      async () => {
        const inserted = await queryOne(
          `INSERT INTO edu.audit_logs (actor, action, resource_type) VALUES ('operator:test', 'TEST_EVT', 'test') RETURNING id`,
        );
        insertedAuditId = inserted.id;
        await expect(
          queryOne(`UPDATE edu.audit_logs SET action = 'TAMPERED' WHERE id = $1`, [insertedAuditId]),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      },
      { actor: 'operator:test', reason: 'verify audit immutability' },
    );

    const ownerClient = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
    await ownerClient.connect();
    try {
      await expect(
        ownerClient.query(`UPDATE edu.audit_logs SET action = 'TAMPERED' WHERE id = $1`, [insertedAuditId]),
      ).rejects.toMatchObject({ code: 'ED001' });
    } finally {
      await ownerClient.end();
    }
  });
});
