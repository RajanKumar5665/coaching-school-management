import { randomInt, randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne, queryRows } from '../../src/database/query.js';
import { getInstitutePool } from '../../src/database/database-manager.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { todayInIndia } from '../../src/shared/utils/date.util.js';
import { runSeed } from '../../src/scripts/seed.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  runAsOperator,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 3 institute operations, run once per database mode (SHARED: main database; DEDICATED: each
 * institute on its own prepared database). Same assertions in both modes.
 */
export const defineInstituteOperationsSuite = ({ mode }) => {
  const provision = (planId, label, dedicatedOwnerUrl) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, dedicatedOwnerUrl)
      : provisionInstitute(operatorToken, planId, label);

  let operatorToken;
  let plans;
  let schoolA;
  let schoolB;
  const ids = {};

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body.error ?? res.body)).toBe(status);
    return res.body.data;
  };

  const shiftDate = (iso, days) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  const newStudent = (client, extra = {}) =>
    call(client, 'post', '/students').send({
      fullName: `Fictional Student ${randomInt(1000, 9999)}`,
      phone: `7${String(randomInt(100000000, 1000000000))}`,
      ...extra,
    });

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const list = await asOperator(operatorToken, 'get', '/subscriptions/plans');
    plans = Object.fromEntries(list.body.data.map((p) => [p.code, p]));
    schoolA = await provision(plans.GROWTH.id, 'opsa', env.DEDICATED_MIGRATION_DATABASE_URL);
    schoolB = await provision(plans.GROWTH.id, 'opsb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    // Academic structure for school A
    ids.session = ok(
      await call(schoolA, 'post', '/academics/sessions').send({
        name: '2026-27',
        startsOn: '2026-04-01',
        endsOn: '2027-03-31',
        isCurrent: true,
      }),
      201,
    ).id;
    ids.standard = ok(
      await call(schoolA, 'post', '/academics/standards').send({ name: 'Class 8', displayOrder: 8 }),
      201,
    ).id;
    ids.sectionA = ok(
      await call(schoolA, 'post', '/academics/sections').send({ standardId: ids.standard, name: 'A' }),
      201,
    ).id;
    ids.sectionB = ok(
      await call(schoolA, 'post', '/academics/sections').send({ standardId: ids.standard, name: 'B' }),
      201,
    ).id;
    ids.subject = ok(
      await call(schoolA, 'post', '/academics/subjects').send({
        name: 'Mathematics',
        code: 'MATH',
        standardId: ids.standard,
      }),
      201,
    ).id;
    ids.otherStandard = ok(await call(schoolB, 'post', '/academics/standards').send({ name: 'Class 8' }), 201).id;
  });

  afterAll(disconnectDatabase);

  describe('academic structure', () => {
    it('rejects references to another institute', async () => {
      const res = await call(schoolA, 'post', '/academics/sections').send({ standardId: ids.otherStandard, name: 'X' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('keeps one current session and enforces optimistic locking', async () => {
      const second = ok(
        await call(schoolA, 'post', '/academics/sessions').send({
          name: '2027-28',
          startsOn: '2027-04-01',
          endsOn: '2028-03-31',
          isCurrent: true,
        }),
        201,
      );
      const list = ok(await call(schoolA, 'get', '/academics/sessions'));
      expect(list.filter((s) => s.isCurrent).map((s) => s.id)).toEqual([second.id]);

      const stale = await call(schoolA, 'patch', `/academics/sessions/${second.id}`).send({
        name: '2027-28 Renamed',
        version: 99,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('STALE_RESOURCE');
    });
  });

  describe('students', () => {
    it('assigns unique DB-generated codes under concurrent admissions', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => newStudent(schoolA, { standardId: ids.standard, sectionId: ids.sectionA })),
      );
      const codes = results.map((r) => ok(r, 201).studentCode);
      expect(new Set(codes).size).toBe(6);
      codes.forEach((c) => expect(c).toMatch(/^STU-\d{5}$/));
      ids.studentsA = results.map((r) => r.body.data.id);
    });

    it('rejects a section that does not belong to the chosen standard', async () => {
      const otherStd = ok(await call(schoolA, 'post', '/academics/standards').send({ name: 'Class 9' }), 201).id;
      const res = await newStudent(schoolA, { standardId: otherStd, sectionId: ids.sectionA });
      expect(res.status).toBe(400);
    });

    it('hides one institute’s students from another', async () => {
      const res = await call(schoolB, 'get', `/students/${ids.studentsA[0]}`);
      expect(res.status).toBe(404);
      const spoof = await call({ ...schoolB, instituteId: schoolA.instituteId }, 'get', '/students');
      expect(spoof.status).toBe(403);
    });

    it('RLS returns no rows from another institute for every Phase 3 table', async () => {
      const tables = [
        'academic_sessions',
        'standards',
        'sections',
        'subjects',
        'students',
        'parents',
        'student_parents',
        'teachers',
        'faculty_allocations',
        'admission_requests',
        'student_attendance',
        'fee_structures',
        'fee_installments',
        'invoices',
        'payment_transactions',
        'fee_receipts',
        'institute_counters',
      ];
      // On institute A's own store (main for SHARED, A's database for DEDICATED), with B's tenant context.
      const client = await (await getInstitutePool(schoolA.instituteId)).connect();
      const counts = {};
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE edu_app');
        await client.query("SELECT set_config('app.institute_id', $1, true)", [schoolB.instituteId]);
        for (const t of tables) {
          counts[t] = (
            await client.query(`SELECT COUNT(*)::int AS n FROM edu.${t} WHERE institute_id = $1`, [schoolA.instituteId])
          ).rows[0].n;
        }
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
      expect(
        Object.values(counts).every((n) => n === 0),
        JSON.stringify(counts),
      ).toBe(true);
    });

    it('enforces the plan student limit under concurrency and blocks writes after lapse', async () => {
      const tiny = ok(
        await asOperator(operatorToken, 'post', '/subscriptions/plans').send({
          code: `TINYS_${randomInt(100000, 999999)}`,
          name: 'Tiny Students',
          monthlyPricePaise: 100,
          studentLimit: 2,
          teacherLimit: 1,
          storageLimitMb: 100,
          isActive: false,
        }),
        201,
      );
      const small = await provision(plans.STARTER.id, 'limit', env.DEDICATED_MIGRATION_DATABASE_URL_3);
      await runAsOperator(() =>
        queryOne(`UPDATE edu.subscriptions SET plan_id = $1 WHERE id = $2`, [tiny.id, small.subscriptionId]),
      );

      const results = await Promise.all([1, 2, 3, 4].map(() => newStudent(small)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      expect(results.filter((r) => r.status === 403).every((r) => r.body.error.code === 'PLAN_LIMIT_REACHED')).toBe(
        true,
      );

      await runAsOperator(() =>
        queryOne(
          `UPDATE edu.subscriptions SET starts_at = now() - interval '60 days', ends_at = now() - interval '20 days', grace_ends_at = now() - interval '10 days' WHERE id = $1`,
          [small.subscriptionId],
        ),
      );
      const write = await newStudent(small);
      expect(write.status).toBe(403);
      expect(write.body.error.code).toBe('SUBSCRIPTION_INACTIVE');
      expect((await call(small, 'get', '/students')).status).toBe(200);
    });
  });

  describe('teachers and class scope', () => {
    let teacher;

    beforeAll(async () => {
      const email = `teacher-${randomUUID().slice(0, 8)}@example.com`;
      const created = ok(
        await call(schoolA, 'post', '/teachers').send({
          fullName: 'Fictional Maths Teacher',
          email,
          qualification: 'M.Sc.',
          permissions: ['academic:mark_student_attendance'],
        }),
        201,
      );
      expect(created.employeeCode).toMatch(/^TCH-\d{4}$/);
      ok(
        await call(schoolA, 'post', `/teachers/${created.id}/allocations`).send({
          subjectId: ids.subject,
          sectionId: ids.sectionA,
        }),
        201,
      );
      teacher = { instituteId: schoolA.instituteId, token: await tenantLogin(email), id: created.id };
    });

    it('refuses owner-only permissions in a teacher grant', async () => {
      const res = await call(schoolA, 'put', `/teachers/${teacher.id}/permissions`).send({
        permissions: ['institute:manage_teachers'],
      });
      expect(res.status).toBe(400);
    });

    it('stops teachers from managing teachers', async () => {
      const res = await call(teacher, 'post', '/teachers').send({ fullName: 'Another', email: 'another@example.com' });
      expect(res.status).toBe(403);
    });

    it('shows teachers only students in their allocated sections', async () => {
      ok(await newStudent(schoolA, { standardId: ids.standard, sectionId: ids.sectionB }), 201);
      const list = ok(await call(teacher, 'get', '/students?limit=100'));
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((s) => s.sectionId === ids.sectionA)).toBe(true);
    });

    it('lists only allocated groups for a teacher and every group for the owner', async () => {
      const mine = ok(await call(teacher, 'get', '/attendance/groups'));
      expect(mine).toEqual([{ sectionId: ids.sectionA, name: 'Class 8 – A' }]);
      const all = ok(await call(schoolA, 'get', '/attendance/groups'));
      expect(all.map((g) => g.sectionId)).toEqual(expect.arrayContaining([ids.sectionA, ids.sectionB]));
    });

    it('lets a teacher mark today for their section only', async () => {
      const today = todayInIndia();
      const entries = ids.studentsA.map((studentId, i) => ({ studentId, status: i === 0 ? 'ABSENT' : 'PRESENT' }));
      const marked = ok(
        await call(teacher, 'post', '/attendance').send({ date: today, sectionId: ids.sectionA, entries }),
      );
      expect(marked).toMatchObject({ created: 6, absent: 1, present: 5 });

      const other = await call(teacher, 'post', '/attendance').send({
        date: today,
        sectionId: ids.sectionB,
        entries: [entries[0]],
      });
      expect(other.status).toBe(403);
      expect(other.body.error.code).toBe('OUT_OF_SCOPE');

      const past = await call(teacher, 'post', '/attendance').send({
        date: shiftDate(today, -1),
        sectionId: ids.sectionA,
        entries,
      });
      expect(past.status).toBe(403);

      const future = await call(schoolA, 'post', '/attendance').send({
        date: shiftDate(today, 1),
        sectionId: ids.sectionA,
        entries,
      });
      expect(future.status).toBe(400);

      const roster = ok(await call(teacher, 'get', `/attendance/roster?date=${today}&sectionId=${ids.sectionA}`));
      expect(roster.students.find((s) => s.studentId === ids.studentsA[0]).status).toBe('ABSENT');

      const report = ok(
        await call(schoolA, 'get', `/attendance/report?month=${today.slice(0, 7)}&sectionId=${ids.sectionA}`),
      );
      expect(report.students.find((s) => s.studentId === ids.studentsA[0])).toMatchObject({ absent: 1, markedDays: 1 });
    });

    it('applies an approved correction', async () => {
      const roster = ok(
        await call(teacher, 'get', `/attendance/roster?date=${todayInIndia()}&sectionId=${ids.sectionA}`),
      );
      const row = roster.students.find((s) => s.studentId === ids.studentsA[0]);
      const correction = ok(
        await call(teacher, 'post', '/attendance/corrections').send({
          attendanceId: row.attendanceId,
          requestedStatus: 'LATE',
          reason: 'Arrived after roll call',
        }),
        201,
      );
      const denied = await call(teacher, 'post', `/attendance/corrections/${correction.id}/decision`).send({
        status: 'APPROVED',
        version: correction.version,
      });
      expect(denied.status).toBe(403);
      ok(
        await call(schoolA, 'post', `/attendance/corrections/${correction.id}/decision`).send({
          status: 'APPROVED',
          version: correction.version,
        }),
      );
      const after = ok(
        await call(teacher, 'get', `/attendance/roster?date=${todayInIndia()}&sectionId=${ids.sectionA}`),
      );
      expect(after.students.find((s) => s.studentId === ids.studentsA[0]).status).toBe('LATE');
    });

    it('decides a leave request exactly once', async () => {
      const leave = ok(
        await call(teacher, 'post', '/teachers/me/leaves').send({
          fromDate: '2027-01-04',
          toDate: '2027-01-05',
          reason: 'Family function',
        }),
        201,
      );
      const [first, second] = await Promise.all([
        call(schoolA, 'post', `/teachers/leaves/${leave.id}/decision`).send({
          status: 'APPROVED',
          version: leave.version,
        }),
        call(schoolA, 'post', `/teachers/leaves/${leave.id}/decision`).send({
          status: 'REJECTED',
          version: leave.version,
        }),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
    });
  });

  describe('admissions', () => {
    it('creates exactly one student when approvals race', async () => {
      const request = ok(
        await call(schoolA, 'post', '/admissions').send({
          fullName: 'Fictional Applicant',
          guardianName: 'Fictional Guardian',
          guardianPhone: '9876500001',
          standardId: ids.standard,
        }),
        201,
      );
      const body = { version: request.version, standardId: ids.standard, sectionId: ids.sectionB };
      const results = await Promise.all(
        [1, 2].map(() => call(schoolA, 'post', `/admissions/${request.id}/approve`).send(body)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200).body.data;
      expect(winner.student.studentCode).toMatch(/^STU-/);
      const student = ok(await call(schoolA, 'get', `/students/${winner.student.id}`));
      expect(student.parents).toEqual([expect.objectContaining({ relation: 'GUARDIAN', phone: '9876500001' })]);
    });
  });

  describe('fees, payments and receipts', () => {
    let structure;

    beforeAll(async () => {
      ok(
        await call(schoolA, 'post', '/fees/discounts').send({
          studentId: ids.studentsA[1],
          discountType: 'PERCENT',
          percentBps: 1000,
          reason: 'Merit scholarship',
        }),
        201,
      );
      structure = ok(
        await call(schoolA, 'post', '/fees/structures').send({
          name: `Class 8 Tuition ${randomInt(1000, 9999)}`,
          standardId: ids.standard,
          lateFeePaise: 5000,
          installments: [
            { label: 'Term 1', dueDate: '2026-04-10', amountPaise: 1_500_000 },
            { label: 'Term 2', dueDate: '2026-10-10', amountPaise: 1_500_001 },
          ],
        }),
        201,
      );
    });

    it('generates discounted invoices idempotently', async () => {
      const first = ok(
        await call(schoolA, 'post', `/fees/structures/${structure.id}/invoices`).send({
          studentIds: ids.studentsA.slice(0, 3),
        }),
      );
      expect(first).toMatchObject({ students: 3, created: 6, skipped: 0 });
      const again = ok(
        await call(schoolA, 'post', `/fees/structures/${structure.id}/invoices`).send({
          studentIds: ids.studentsA.slice(0, 3),
        }),
      );
      expect(again).toMatchObject({ created: 0, skipped: 6 });

      const invoices = ok(await call(schoolA, 'get', `/fees/invoices?studentId=${ids.studentsA[1]}`));
      expect(invoices.reduce((sum, i) => sum + i.discountPaise, 0)).toBe(300_000);
      expect(invoices[0].invoiceNumber).toMatch(/^INV-\d{6}$/);
    });

    it('lets only one of two racing full payments through', async () => {
      const [invoice] = ok(await call(schoolA, 'get', `/fees/invoices?studentId=${ids.studentsA[0]}&status=UNPAID`));
      const pay = () =>
        call(schoolA, 'post', `/fees/invoices/${invoice.id}/payments`).send({
          amountPaise: invoice.grossPaise,
          method: 'UPI',
          reference: 'UTR-FICTIONAL',
        });
      const results = await Promise.all([pay(), pay()]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const winner = results.find((r) => r.status === 201).body.data;
      expect(winner.receipt.receiptNumber).toMatch(/^RCPT-\d{6}$/);
      expect(winner.invoice.status).toBe('PAID');
      ids.payment = winner.payment.id;
      ids.receipt = winner.receipt.id;
      ids.paidInvoice = invoice.id;
    });

    it('refunds within the paid amount and reopens the invoice', async () => {
      const over = await call(schoolA, 'post', `/fees/payments/${ids.payment}/refunds`).send({
        amountPaise: 1_500_001,
        reason: 'Too much',
      });
      expect(over.status).toBe(409);
      const refund = ok(
        await call(schoolA, 'post', `/fees/payments/${ids.payment}/refunds`).send({
          amountPaise: 500_000,
          reason: 'Fee revision',
        }),
        201,
      );
      expect(refund.invoice).toMatchObject({ status: 'PARTIALLY_PAID', paidPaise: 1_000_000 });

      const receipt = ok(await call(schoolA, 'get', `/fees/receipts/${ids.receipt}`));
      expect(receipt.amountPaise).toBe(1_500_000);
      const summary = ok(await call(schoolA, 'get', '/fees/summary?from=2026-01-01&to=2030-12-31'));
      expect(summary.refundedPaise).toBe(500_000);
    });

    it('denies ledger updates to the app role (grants), with an insert-only trigger behind it', async () => {
      await expect(
        withRoutedInstituteTransaction({ instituteId: schoolA.instituteId, actor: 'test:ledger' }, () =>
          queryRows(`UPDATE edu.payment_transactions SET amount_paise = 1 WHERE id = $1`, [ids.payment]),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('returns an invoice with its letterhead and the payments made against it', async () => {
      const invoice = ok(await call(schoolA, 'get', `/fees/invoices/${ids.paidInvoice}`));
      expect(invoice.institute).toMatchObject({ name: expect.any(String), code: expect.any(String) });
      expect(invoice.payments.length).toBeGreaterThan(0);
      // What was paid, less refunds, is what the invoice shows as paid.
      const net = invoice.payments.reduce((sum, p) => sum + Number(p.amountPaise) - Number(p.refundedPaise), 0);
      expect(net).toBe(Number(invoice.paidPaise));
      expect(invoice.payments[0]).toMatchObject({ receiptNumber: expect.any(String), method: expect.any(String) });
      expect((await call(schoolB, 'get', `/fees/invoices/${ids.paidInvoice}`)).status).toBe(404);
    });

    it('refuses to cancel a paid invoice', async () => {
      const invoice = ok(await call(schoolA, 'get', `/fees/invoices/${ids.paidInvoice}`));
      const res = await call(schoolA, 'post', `/fees/invoices/${ids.paidInvoice}/cancel`).send({
        reason: 'Mistake',
        version: invoice.version,
      });
      expect(res.status).toBe(409);
    });
  });

  // Cross-store consistency that only matters when tenant data lives in its own database.
  describe.runIf(mode === 'DEDICATED')('dedicated database consistency', () => {
    const ownerA = () => new pg.Client({ connectionString: env.DEDICATED_MIGRATION_DATABASE_URL });
    const asOwnerA = async (sql) => {
      const c = ownerA();
      await c.connect();
      try {
        await c.query(sql);
      } finally {
        await c.end();
      }
    };

    it('removes the central membership when the tenant step of teacher creation fails', async () => {
      const email = `staged-${randomUUID().slice(0, 8)}@example.com`;
      const body = { fullName: 'Fictional Staged Teacher', email };
      await asOwnerA('REVOKE INSERT ON edu.teachers FROM edu_app');
      try {
        const failed = await call(schoolA, 'post', '/teachers').send(body);
        expect(failed.status).toBe(403);
      } finally {
        await asOwnerA('GRANT INSERT ON edu.teachers TO edu_app');
      }
      const orphans = await runAsOperator(() =>
        queryOne(
          `SELECT COUNT(*)::int AS n FROM edu.institute_members m JOIN edu.users u ON u.id = m.user_id
           WHERE m.institute_id = $1 AND u.email = $2 AND m.deleted_at IS NULL`,
          [schoolA.instituteId, email],
        ),
      );
      expect(orphans.n).toBe(0);
      const retried = await call(schoolA, 'post', '/teachers').send(body);
      expect(retried.status, JSON.stringify(retried.body.error)).toBe(201);
    });

    it('counts students from the dedicated database in the plan usage report', async () => {
      const listed = ok(await call(schoolA, 'get', '/students?status=ACTIVE&limit=100'));
      const usage = await call(schoolA, 'get', '/billing/usage');
      expect(usage.status, JSON.stringify(usage.body.error)).toBe(200);
      expect(usage.body.data.students.used).toBe(listed.length);
      expect(listed.length).toBeGreaterThan(0);
    });
  });
};
