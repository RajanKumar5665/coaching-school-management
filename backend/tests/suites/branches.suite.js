import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { runSeed } from '../../src/scripts/seed.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 2: branches and branch-scoped access. Run once per database mode (SHARED and DEDICATED).
 * The database enforces the scope (restrictive RLS on app.branch_scope); these tests go through the API.
 */
export const defineBranchSuite = ({ mode }) => {
  let operatorToken;
  let schoolA;
  let schoolB;
  const ids = {};
  const staff = {};

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url)
      : provisionInstitute(operatorToken, planId, label);

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const fails = (res, status, code) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (code) expect(res.body.error.code).toBe(code);
    return res.body.error;
  };
  /** Same as call(), narrowed to one branch with X-Branch-Id. */
  const inBranch = (client, branchId, method, path) => call(client, method, path).set('X-Branch-Id', branchId);
  /** branch_id of a tenant row, read with no branch scope. */
  const branchOf = (table, id) =>
    withRoutedInstituteTransaction({ instituteId: schoolA.instituteId, actor: 'test:branches' }, async () => {
      const row = await queryOne(`SELECT branch_id FROM edu.${table} WHERE id = $1`, [id]);
      return row?.branch_id ?? null;
    });

  const addStaff = async (client, roleCode, body) => {
    const email = `br-${roleCode.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`;
    const user = ok(
      await call(client, 'post', '/users').send({ fullName: `Fictional ${roleCode} Person`, email, roleCode, ...body }),
      201,
    );
    return { instituteId: client.instituteId, token: await tenantLogin(email), memberId: user.memberId, user };
  };
  const newStudent = (client, extra = {}) =>
    call(client, 'post', '/students').send({
      fullName: `Fictional Student ${randomInt(1000, 9999)}`,
      phone: `7${String(randomInt(100000000, 1000000000))}`,
      ...extra,
    });
  const newInvoice = (client, studentId) =>
    call(client, 'post', '/fees/invoices').send({
      studentId,
      description: 'Fictional activity fee',
      dueDate: '2026-12-31',
      grossPaise: 50000,
    });

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    schoolA = await provision(plans.GROWTH.id, 'bra', env.DEDICATED_MIGRATION_DATABASE_URL);
    schoolB = await provision(plans.GROWTH.id, 'brb', env.DEDICATED_MIGRATION_DATABASE_URL_2);
  });

  afterAll(disconnectDatabase);

  describe(`branches (${mode})`, () => {
    it('gives every new institute one active default branch, visible in the context', async () => {
      const branches = ok(await call(schoolA, 'get', '/branches'));
      expect(branches).toHaveLength(1);
      expect(branches[0]).toMatchObject({ code: 'MAIN', isDefault: true, status: 'ACTIVE', branchType: 'SCHOOL' });
      ids.main = branches[0].id;
      const ctx = ok(await call(schoolA, 'get', '/context'));
      expect(ctx.allBranches).toBe(true);
      expect(ctx.branches.map((b) => b.id)).toEqual([ids.main]);
      expect(ctx.selectedBranchId).toBeNull();
      ids.mainB = ok(await call(schoolB, 'get', '/branches'))[0].id;
    });

    it('adds a branch and rejects duplicates, bad codes, stale edits and deactivating the default', async () => {
      const north = ok(
        await call(schoolA, 'post', '/branches').send({ code: 'north-1', name: 'North Campus', branchType: 'SCHOOL' }),
        201,
      );
      expect(north).toMatchObject({ code: 'NORTH-1', isDefault: false, status: 'ACTIVE', version: 1 });
      ids.north = north.id;
      fails(
        await call(schoolA, 'post', '/branches').send({ code: 'NORTH-1', name: 'Another', branchType: 'SCHOOL' }),
        409,
        'DUPLICATE_RESOURCE',
      );
      fails(
        await call(schoolA, 'post', '/branches').send({ code: 'NEW', name: 'north campus', branchType: 'SCHOOL' }),
        409,
        'DUPLICATE_RESOURCE',
      );
      fails(await call(schoolA, 'post', '/branches').send({ code: '-X', name: 'Bad', branchType: 'SCHOOL' }), 400);
      fails(
        await call(schoolA, 'patch', `/branches/${ids.main}`).send({ version: 1, status: 'INACTIVE' }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      ok(await call(schoolA, 'patch', `/branches/${ids.north}`).send({ version: 1, address: 'Fictional North Road' }));
      fails(
        await call(schoolA, 'patch', `/branches/${ids.north}`).send({ version: 1, name: 'Late' }),
        409,
        'STALE_RESOURCE',
      );
      // Another institute's branch is not found here.
      fails(await call(schoolA, 'patch', `/branches/${ids.mainB}`).send({ version: 1, name: 'Mine now' }), 404);
    });

    it('accepts only an accessible branch in X-Branch-Id', async () => {
      fails(await inBranch(schoolA, ids.mainB, 'get', '/students'), 403, 'BRANCH_ACCESS_DENIED');
      fails(await inBranch(schoolA, randomUUID(), 'get', '/students'), 403, 'BRANCH_ACCESS_DENIED');
      fails(await inBranch(schoolA, 'not-a-uuid', 'get', '/students'), 400);
      const ctx = ok(await inBranch(schoolA, ids.north, 'get', '/context'));
      expect(ctx.selectedBranchId).toBe(ids.north);
    });

    it('allows the same class name in two branches and filters lists by branch', async () => {
      ids.mainStd = ok(
        await inBranch(schoolA, ids.main, 'post', '/academics/standards').send({ name: 'Class 6' }),
        201,
      ).id;
      ids.northStd = ok(
        await inBranch(schoolA, ids.north, 'post', '/academics/standards').send({ name: 'Class 6' }),
        201,
      ).id;
      fails(await inBranch(schoolA, ids.north, 'post', '/academics/standards').send({ name: 'class 6' }), 409);
      expect(await branchOf('standards', ids.mainStd)).toBe(ids.main);
      expect(await branchOf('standards', ids.northStd)).toBe(ids.north);

      const northOnly = ok(await inBranch(schoolA, ids.north, 'get', '/academics/standards'));
      expect(northOnly.map((s) => s.id)).toEqual([ids.northStd]);
      const all = ok(await call(schoolA, 'get', '/academics/standards'));
      expect(all.map((s) => s.id).sort()).toEqual([ids.mainStd, ids.northStd].sort());
    });

    it('puts child records in their parent’s branch and refuses parents outside the scope', async () => {
      // No header: the owner works across branches; the section follows its standard.
      ids.northSec = ok(
        await call(schoolA, 'post', '/academics/sections').send({ standardId: ids.northStd, name: 'A' }),
        201,
      ).id;
      expect(await branchOf('sections', ids.northSec)).toBe(ids.north);
      // Narrowed to MAIN, the North standard does not exist.
      const hidden = await inBranch(schoolA, ids.main, 'post', '/academics/sections').send({
        standardId: ids.northStd,
        name: 'B',
      });
      expect([400, 404, 409]).toContain(hidden.status);

      ids.northStudent = ok(await newStudent(schoolA, { standardId: ids.northStd, sectionId: ids.northSec }), 201).id;
      ids.mainStudent = ok(
        await inBranch(schoolA, ids.main, 'post', '/students').send({
          fullName: 'Fictional Main Student',
          phone: `7${String(randomInt(100000000, 1000000000))}`,
          standardId: ids.mainStd,
        }),
        201,
      ).id;
      expect(await branchOf('students', ids.northStudent)).toBe(ids.north);
      expect(await branchOf('students', ids.mainStudent)).toBe(ids.main);

      ids.northInvoice = ok(await newInvoice(schoolA, ids.northStudent), 201).id;
      ids.mainInvoice = ok(await newInvoice(schoolA, ids.mainStudent), 201).id;
      expect(await branchOf('invoices', ids.northInvoice)).toBe(ids.north);
      const paid = ok(
        await call(schoolA, 'post', `/fees/invoices/${ids.northInvoice}/payments`).send({
          amountPaise: 20000,
          method: 'CASH',
        }),
        201,
      );
      expect(await branchOf('payment_transactions', paid.payment.id)).toBe(ids.north);
      expect(await branchOf('fee_receipts', paid.receipt.id)).toBe(ids.north);
    });
  });

  describe(`users and branch access (${mode})`, () => {
    it('validates new staff users', async () => {
      fails(
        await call(schoolA, 'post', '/users').send({
          fullName: 'Fictional Nobody',
          email: `br-x-${randomUUID().slice(0, 8)}@example.com`,
          roleCode: 'ACCOUNTANT',
        }),
        400,
      );
      fails(
        await call(schoolA, 'post', '/users').send({
          fullName: 'Fictional Teacher Role',
          email: `br-t-${randomUUID().slice(0, 8)}@example.com`,
          roleCode: 'TEACHER',
          branchIds: [ids.main],
        }),
        400,
      );
      fails(
        await call(schoolA, 'post', '/users').send({
          fullName: 'Fictional Wrong Branch',
          email: `br-w-${randomUUID().slice(0, 8)}@example.com`,
          roleCode: 'ACCOUNTANT',
          branchIds: [ids.mainB],
        }),
        404,
      );
    });

    it('limits an accountant to their branch for reads and writes', async () => {
      staff.accountant = await addStaff(schoolA, 'ACCOUNTANT', { branchIds: [ids.north] });
      expect(staff.accountant.user).toMatchObject({
        roleCode: 'ACCOUNTANT',
        allBranches: false,
        branchIds: [ids.north],
      });
      const acc = staff.accountant;

      const ctx = ok(await call(acc, 'get', '/context'));
      expect(ctx.allBranches).toBe(false);
      expect(ctx.branches.map((b) => b.id)).toEqual([ids.north]);

      const students = ok(await call(acc, 'get', '/students'));
      expect(students.map((s) => s.id)).toEqual([ids.northStudent]);
      fails(await call(acc, 'get', `/students/${ids.mainStudent}`), 404);
      fails(await inBranch(acc, ids.main, 'get', '/students'), 403, 'BRANCH_ACCESS_DENIED');
      fails(await newStudent(acc), 403);

      const invoices = ok(await call(acc, 'get', '/fees/invoices'));
      expect(invoices.map((i) => i.id)).toEqual([ids.northInvoice]);
      ok(
        await call(acc, 'post', `/fees/invoices/${ids.northInvoice}/payments`).send({
          amountPaise: 1000,
          method: 'CASH',
        }),
        201,
      );
      fails(
        await call(acc, 'post', `/fees/invoices/${ids.mainInvoice}/payments`).send({
          amountPaise: 1000,
          method: 'CASH',
        }),
        404,
      );
      fails(await newInvoice(acc, ids.mainStudent), 404);
      fails(await call(acc, 'get', '/users'), 403);
      fails(await call(acc, 'post', '/branches').send({ code: 'ACC', name: 'Nope', branchType: 'SCHOOL' }), 403);
    });

    it('gives admission staff admissions and read-only students, nothing else', async () => {
      staff.admissions = await addStaff(schoolA, 'ADMISSION_STAFF', { branchIds: [ids.main] });
      ok(await call(staff.admissions, 'get', '/admissions'));
      const students = ok(await call(staff.admissions, 'get', '/students'));
      expect(students.map((s) => s.id)).toEqual([ids.mainStudent]);
      fails(await call(staff.admissions, 'get', '/fees/invoices'), 403);
      fails(await newStudent(staff.admissions), 403);
    });

    it('lets a principal work in their branch but not grant what they do not hold', async () => {
      staff.principal = await addStaff(schoolA, 'PRINCIPAL', { branchIds: [ids.north] });
      const p = staff.principal;
      const created = ok(await newStudent(p, { standardId: ids.northStd }), 201);
      expect(await branchOf('students', created.id)).toBe(ids.north);
      fails(
        await call(p, 'post', '/teachers').send({
          fullName: 'Fictional Fee Teacher',
          email: `br-ft-${randomUUID().slice(0, 8)}@example.com`,
          permissions: ['institute:manage_fees'],
        }),
        403,
      );
      fails(await call(p, 'post', '/branches').send({ code: 'PRN', name: 'Nope', branchType: 'SCHOOL' }), 403);
    });

    it('creates a teacher in the requested branch with access to it', async () => {
      const email = `br-teacher-${randomUUID().slice(0, 8)}@example.com`;
      const teacher = ok(
        await inBranch(schoolA, ids.north, 'post', '/teachers').send({ fullName: 'Fictional North Teacher', email }),
        201,
      );
      expect(await branchOf('teachers', teacher.id)).toBe(ids.north);
      const client = { instituteId: schoolA.instituteId, token: await tenantLogin(email) };
      const ctx = ok(await call(client, 'get', '/context'));
      expect(ctx.branches.map((b) => b.id)).toEqual([ids.north]);
      const users = ok(await call(schoolA, 'get', '/users'));
      expect(users.find((u) => u.memberId === teacher.memberId)).toMatchObject({
        roleCode: 'TEACHER',
        branchIds: [ids.north],
      });
    });

    it('changes access: moves branches, grants every branch, and protects the owner and self', async () => {
      const acc = staff.accountant;
      ok(await call(schoolA, 'put', `/users/${acc.memberId}/access`).send({ branchIds: [ids.main] }));
      expect(ok(await call(acc, 'get', '/students')).map((s) => s.id)).toEqual([ids.mainStudent]);

      ok(await call(schoolA, 'put', `/users/${acc.memberId}/access`).send({ branchIds: [], allBranches: true }));
      const ctx = ok(await call(acc, 'get', '/context'));
      expect(ctx.allBranches).toBe(true);
      expect(ok(await call(acc, 'get', '/students')).length).toBeGreaterThanOrEqual(3);

      ok(
        await call(schoolA, 'put', `/users/${acc.memberId}/access`).send({
          branchIds: [ids.north],
          allBranches: false,
        }),
      );
      expect(ok(await call(acc, 'get', '/context')).allBranches).toBe(false);

      const ownerCtx = ok(await call(schoolA, 'get', '/context'));
      fails(await call(schoolA, 'put', `/users/${ownerCtx.memberId}/access`).send({ branchIds: [] }), 403);
      fails(await call(schoolA, 'put', `/users/${randomUUID()}/access`).send({ branchIds: [] }), 404);
      // Another institute's member is not found.
      fails(await call(schoolB, 'put', `/users/${acc.memberId}/access`).send({ branchIds: [] }), 404);
    });

    it('deactivates a staff account, which then loses access', async () => {
      ok(await call(schoolA, 'post', `/users/${staff.admissions.memberId}/status`).send({ status: 'INACTIVE' }));
      fails(await call(staff.admissions, 'get', '/context'), 403, 'TENANT_ACCESS_DENIED');
      const user = ok(
        await call(schoolA, 'post', `/users/${staff.admissions.memberId}/status`).send({ status: 'ACTIVE' }),
      );
      expect(user.status).toBe('ACTIVE');
    });

    it('hides inactive branches from restricted members', async () => {
      const north = ok(await call(schoolA, 'get', '/branches')).find((b) => b.id === ids.north);
      ok(await call(schoolA, 'patch', `/branches/${ids.north}`).send({ version: north.version, status: 'INACTIVE' }));
      const ctx = ok(await call(staff.accountant, 'get', '/context'));
      expect(ctx.branches).toEqual([]);
      expect(ok(await call(staff.accountant, 'get', '/students'))).toEqual([]);
      // The owner still sees it (to reactivate it), but new records cannot go there.
      expect(ok(await call(schoolA, 'get', '/branches')).map((b) => b.id)).toContain(ids.north);
      fails(await inBranch(schoolA, ids.north, 'post', '/academics/standards').send({ name: 'Class 7' }), 403);
      const again = ok(await call(schoolA, 'get', '/branches')).find((b) => b.id === ids.north);
      ok(await call(schoolA, 'patch', `/branches/${ids.north}`).send({ version: again.version, status: 'ACTIVE' }));
    });
  });

  describe(`operator branch management (${mode})`, () => {
    it('lists, adds and edits an institute’s branches from the vendor console', async () => {
      const list = (await asOperator(operatorToken, 'get', `/institutes/${schoolA.instituteId}/branches`)).body.data;
      expect(list.map((b) => b.code).sort()).toEqual(['MAIN', 'NORTH-1']);
      const south = await asOperator(operatorToken, 'post', `/institutes/${schoolA.instituteId}/branches`).send({
        code: 'SOUTH',
        name: 'South Campus',
        branchType: 'COACHING',
      });
      expect(south.status, JSON.stringify(south.body)).toBe(201);
      const edited = await asOperator(
        operatorToken,
        'patch',
        `/institutes/${schoolA.instituteId}/branches/${south.body.data.id}`,
      ).send({ version: 1, name: 'South Coaching Campus' });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      const main = list.find((b) => b.isDefault);
      const refused = await asOperator(
        operatorToken,
        'patch',
        `/institutes/${schoolA.instituteId}/branches/${main.id}`,
      ).send({ version: main.version, status: 'INACTIVE' });
      expect(refused.status).toBe(409);
      // The owner sees the new branch; school B does not.
      expect(ok(await call(schoolA, 'get', '/branches')).map((b) => b.code)).toContain('SOUTH');
      expect(ok(await call(schoolB, 'get', '/branches')).map((b) => b.code)).toEqual(['MAIN']);
    });

    it('counts this institute’s branches on the vendor dashboard', async () => {
      if (mode === 'SHARED') {
        const res = await asOperator(operatorToken, 'get', '/dashboard');
        expect(res.status).toBe(200);
        expect(res.body.data.metrics.totalBranches).toBeGreaterThanOrEqual(3);
        return;
      }
      // Dedicated counts are gathered in the background; poll until this database has answered.
      let entry;
      for (let attempt = 0; attempt < 30 && !entry?.healthy; attempt += 1) {
        const res = await asOperator(operatorToken, 'get', '/dashboard');
        expect(res.status).toBe(200);
        entry = res.body.data.databases.dedicated.find((d) => d.instituteId === schoolA.instituteId);
        if (!entry?.healthy) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      expect(entry).toMatchObject({ healthy: true, branches: 3 });
      expect(entry.students).toBeGreaterThanOrEqual(3);
    }, 180000);

    it('needs operator authentication', async () => {
      const res = await asOperator(schoolA.token, 'get', `/institutes/${schoolA.instituteId}/branches`);
      expect(res.status).toBe(401);
    });
  });
};
