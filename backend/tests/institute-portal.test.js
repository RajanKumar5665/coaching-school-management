import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { runSeed } from '../src/scripts/seed.js';
import { asOperator, call, operatorLogin, provisionInstitute, tenantLogin } from './helpers/institute-fixture.js';

let operatorToken;
let owner;
let teacher;

beforeAll(async () => {
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
  await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
  operatorToken = await operatorLogin();
  const plans = Object.fromEntries(
    (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
  );
  owner = await provisionInstitute(operatorToken, plans.GROWTH.id, 'portal');
  const email = `portal-teacher-${randomUUID().slice(0, 8)}@example.com`;
  const created = await call(owner, 'post', '/teachers').send({
    fullName: 'Fictional Portal Teacher',
    email,
    permissions: ['academic:mark_student_attendance'],
  });
  expect(created.status, JSON.stringify(created.body.error)).toBe(201);
  teacher = { instituteId: owner.instituteId, token: await tenantLogin(email) };
});

afterAll(disconnectDatabase);

describe('institute portal endpoints', () => {
  it('returns the caller context (role, permissions, modules)', async () => {
    const ctx = await call(teacher, 'get', '/context');
    expect(ctx.status).toBe(200);
    expect(ctx.body.data).toMatchObject({
      roleCode: 'TEACHER',
      instituteId: owner.instituteId,
      databaseMode: 'SHARED',
    });
    expect(ctx.body.data.permissions).toContain('academic:mark_student_attendance');
    expect(ctx.body.data.modules.fees).toBe('ENABLED');
  });

  it('gives the owner every block, including fees', async () => {
    const res = await call(owner, 'get', '/dashboard');
    expect(res.status, JSON.stringify(res.body.error)).toBe(200);
    expect(Object.keys(res.body.data.blocks).sort()).toEqual(
      [
        'admissions',
        'attendanceToday',
        'feesThisMonth',
        'students',
        'teachers',
        // Phase 4: setup progress, trends, distributions and work lists (one branch: no branch comparison).
        'setup',
        'session',
        'admissionTrend',
        'strength',
        'attendanceTrend',
        'groupAttendanceToday',
        'staffToday',
        'collectionTrend',
        'overdueInvoices',
        'recentAdmissions',
        'pendingAdmissions',
        'recentActivity',
        // Phase 5A: calendar events for every member.
        'upcomingEvents',
        // Phase 5B: homework summary.
        'homework',
      ].sort(),
    );
    expect(res.body.data.blocks.teachers).toMatchObject({ active: 1 });
    expect(res.body.data.blocks.feesThisMonth).toMatchObject({ collectedPaise: 0 });
  });

  it('omits unauthorised blocks for a teacher (absent, not zero)', async () => {
    const res = await call(teacher, 'get', '/dashboard');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.blocks).sort()).toEqual([
      'attendanceToday',
      'homework',
      'myPeriodsToday',
      'session',
      'students',
      'upcomingEvents',
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/Paise|feesThisMonth|admissions|teachers/);
  });

  it('drops a block when its module is disabled, even for the owner', async () => {
    const off = await asOperator(operatorToken, 'put', `/institutes/${owner.instituteId}/modules`).send({
      modules: [{ moduleCode: 'fees', state: 'DISABLED' }],
    });
    expect(off.status).toBe(200);
    try {
      const res = await call(owner, 'get', '/dashboard');
      expect(res.body.data.blocks.feesThisMonth).toBeUndefined();
    } finally {
      await asOperator(operatorToken, 'put', `/institutes/${owner.instituteId}/modules`).send({
        modules: [{ moduleCode: 'fees', state: 'ENABLED' }],
      });
    }
  });

  it('lets only profile managers download the registration QR', async () => {
    const qr = await call(owner, 'get', '/registration-qr');
    expect(qr.status).toBe(200);
    expect(qr.body.data.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await call(teacher, 'get', '/registration-qr')).status).toBe(403);
  });
});
