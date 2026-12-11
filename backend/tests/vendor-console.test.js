import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne } from '../src/database/query.js';
import { runSeed } from '../src/scripts/seed.js';
import { asOperator, call, operatorLogin, provisionInstitute, runAsOperator } from './helpers/institute-fixture.js';

const fails = (res, status) => expect(res.status, JSON.stringify(res.body)).toBe(status);

// Dedicated databases answer in the background, so totals can grow between two loads. These fixtures live on the
// shared database: compare the shared part (the total minus what the dedicated databases reported).
const sharedPart = (data, key) =>
  data.metrics[key === 'branches' ? 'totalBranches' : 'totalStudents'] -
  data.databases.dedicated.reduce((sum, d) => sum + (d[key] ?? 0), 0);

/** Phase 3: vendor dashboard and per-institute integrations (central data, main database). */
describe('vendor console', () => {
  let token;
  let school;
  let other;

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    token = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(token, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provisionInstitute(token, plans.GROWTH.id, 'vendor');
    other = await provisionInstitute(token, plans.GROWTH.id, 'vendorb');
  });

  afterAll(disconnectDatabase);

  describe('dashboard', () => {
    it('reports platform metrics, charts and lists from real data', async () => {
      const before = (await asOperator(token, 'get', '/dashboard')).body.data;
      const added = await call(school, 'post', '/branches').send({
        code: 'EAST',
        name: 'East Campus',
        branchType: 'SCHOOL',
      });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      const student = await call(school, 'post', '/students').send({
        fullName: 'Fictional Vendor Student',
        phone: '7012345678',
      });
      expect(student.status, JSON.stringify(student.body)).toBe(201);

      const res = await asOperator(token, 'get', '/dashboard');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { metrics, charts, tables, databases } = res.body.data;
      expect(metrics.totalInstitutes).toBeGreaterThanOrEqual(2);
      expect(sharedPart(res.body.data, 'branches')).toBe(sharedPart(before, 'branches') + 1);
      expect(sharedPart(res.body.data, 'students')).toBe(sharedPart(before, 'students') + 1);
      expect(metrics.totalStaff).toBeGreaterThanOrEqual(2);
      expect(charts.instituteGrowth).toHaveLength(12);
      expect(charts.revenue).toHaveLength(12);
      expect(charts.branchGrowth).toHaveLength(12);
      expect(charts.branchGrowth.at(-1).count).toBeGreaterThanOrEqual(3);
      expect(charts.moduleUsage.find((m) => m.code === 'fees').value).toBeGreaterThanOrEqual(2);
      expect(charts.moduleUsage.find((m) => m.code === 'whatsapp').state).toBe('COMING_SOON');
      expect(tables.recentInstitutes.map((i) => i.id)).toEqual(
        expect.arrayContaining([school.instituteId, other.instituteId]),
      );
      expect(Array.isArray(tables.attention)).toBe(true);
      // Operator sign-ins stay in the audit log; the dashboard lists changes only.
      expect(tables.recentActivity.some((entry) => entry.resource_type === 'operator_user')).toBe(false);
      expect(typeof databases.shared).toBe('number');
    });

    it('needs an operator token', async () => {
      fails(await asOperator(school.token, 'get', '/dashboard'), 401);
    });
  });

  describe('integrations', () => {
    const path = () => `/institutes/${school.instituteId}/integrations`;

    it('lists the provider catalogue', async () => {
      const res = await asOperator(token, 'get', '/institutes/integration-providers');
      expect(res.status).toBe(200);
      expect(res.body.data.PAYMENTS.map((p) => p.code)).toContain('RAZORPAY');
      expect(res.body.data.SMS[0].secrets.length).toBeGreaterThan(0);
    });

    it('stores secrets encrypted and never returns them', async () => {
      const saved = await asOperator(token, 'put', `${path()}/PAYMENTS`).send({
        provider: 'RAZORPAY',
        settings: { keyId: 'rzp_test_fictional' },
        secrets: { keySecret: 'fictional-secret-value', webhookSecret: 'fictional-webhook-value' },
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.data).toMatchObject({
        channel: 'PAYMENTS',
        provider: 'RAZORPAY',
        status: 'ACTIVE',
        settings: { keyId: 'rzp_test_fictional' },
        secretFields: ['keySecret', 'webhookSecret'],
        version: 1,
      });
      expect(JSON.stringify(saved.body)).not.toContain('fictional-secret-value');

      const row = await runAsOperator(() =>
        queryOne(`SELECT secret_ciphertext FROM edu.institute_integrations WHERE id = $1`, [saved.body.data.id]),
      );
      expect(row.secret_ciphertext).toMatch(/^v1\./);
      expect(row.secret_ciphertext).not.toContain('fictional');

      const list = await asOperator(token, 'get', path());
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain('fictional-secret-value');
      expect(JSON.stringify(list.body)).not.toContain('v1.');

      const audit = await runAsOperator(() =>
        queryOne(`SELECT metadata FROM edu.audit_logs WHERE resource_id = $1 AND action = 'INTEGRATION_CONFIGURED'`, [
          saved.body.data.id,
        ]),
      );
      expect(audit.metadata.changedSecrets).toEqual(['keySecret', 'webhookSecret']);
      expect(JSON.stringify(audit.metadata)).not.toContain('fictional-secret-value');
    });

    it('keeps stored secrets on update, needs the version, and rejects stale edits', async () => {
      fails(
        await asOperator(token, 'put', `${path()}/PAYMENTS`).send({
          provider: 'RAZORPAY',
          settings: { keyId: 'rzp_x' },
        }),
        400,
      );
      const updated = await asOperator(token, 'put', `${path()}/PAYMENTS`).send({
        provider: 'RAZORPAY',
        status: 'DISABLED',
        settings: { keyId: 'rzp_test_changed' },
        version: 1,
      });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.data).toMatchObject({
        status: 'DISABLED',
        version: 2,
        secretFields: ['keySecret', 'webhookSecret'],
      });
      fails(
        await asOperator(token, 'put', `${path()}/PAYMENTS`).send({
          provider: 'RAZORPAY',
          settings: { keyId: 'rzp_late' },
          version: 1,
        }),
        409,
      );
    });

    it('validates providers and fields per channel', async () => {
      fails(await asOperator(token, 'put', `${path()}/SMS`).send({ provider: 'RAZORPAY', settings: {} }), 400);
      fails(
        await asOperator(token, 'put', `${path()}/SMS`).send({ provider: 'MSG91', settings: { senderId: 'NSTAR' } }),
        400,
      );
      fails(
        await asOperator(token, 'put', `${path()}/SMS`).send({
          provider: 'MSG91',
          settings: { senderId: 'NSTAR', dltEntityId: '1201', extra: 'x' },
          secrets: { authKey: 'k' },
        }),
        400,
      );
      fails(await asOperator(token, 'put', `${path()}/FAX`).send({ provider: 'X1', settings: {} }), 400);
      fails(
        await asOperator(token, 'put', `/institutes/00000000-0000-4000-8000-000000000000/integrations/SMS`).send({
          provider: 'MSG91',
          settings: { senderId: 'NSTAR', dltEntityId: '1201' },
          secrets: { authKey: 'k' },
        }),
        404,
      );
      const sms = await asOperator(token, 'put', `${path()}/SMS`).send({
        provider: 'MSG91',
        settings: { senderId: 'NSTAR', dltEntityId: '1201' },
        secrets: { authKey: 'fictional-auth-key' },
      });
      expect(sms.status, JSON.stringify(sms.body)).toBe(200);
      // Switching provider needs that provider's secrets (nothing carries over between providers).
      fails(
        await asOperator(token, 'put', `${path()}/SMS`).send({
          provider: 'TWILIO',
          settings: { accountSid: 'AC1', fromNumber: '+911234567890' },
          version: 1,
        }),
        400,
      );
    });

    it('keeps each institute’s integrations separate and out of the institute portal', async () => {
      const list = await asOperator(token, 'get', `/institutes/${other.instituteId}/integrations`);
      expect(list.body.data).toEqual([]);
      fails(await call(school, 'get', '/integrations'), 404);
    });
  });
});
