import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { addMonths, toPeriod } from '../../src/modules/fee/fee.helper.js';
import { runSeed } from '../../src/scripts/seed.js';
import { todayInIndia } from '../../src/shared/utils/date.util.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 6 (finance): fee categories, recurring fees with idempotent period billing, discounts on recurring fees,
 * late fees from recurring fees, the student ledger, the dues report and the per-category summary, with
 * permission and isolation checks. Run once per database mode (SHARED and DEDICATED).
 */
export const defineFinanceSuite = ({ mode }) => {
  let operatorToken;
  let coaching;
  let other;
  let teacher;
  const ids = {};
  const thisMonth = toPeriod(todayInIndia());
  const lastMonth = addMonths(thisMonth, -1);
  const month = (period) => period.slice(0, 7);

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url, 'COACHING')
      : provisionInstitute(operatorToken, planId, label, 'COACHING');

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const fails = (res, status, code) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (code) expect(res.body.error.code).toBe(code);
    return res.body;
  };
  const created = async (res) => ok(await res, 201);
  const invoicesOf = async (inst, query) =>
    ok(await call(inst, 'get', '/fees/invoices').query({ limit: 100, ...query }));

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    coaching = await provision(plans.GROWTH.id, 'fina', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'finb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.course = (await created(call(coaching, 'post', '/academics/courses').send({ name: 'NEET Prep' }))).id;
    const batch = async (name) =>
      (
        await created(
          call(coaching, 'post', '/academics/batches').send({
            courseId: ids.course,
            name,
            startTime: '07:00',
            endTime: '10:00',
            daysOfWeek: [1, 2, 3, 4, 5],
          }),
        )
      ).id;
    ids.morning = await batch('Morning');
    ids.evening = await batch('Evening');
    const student = async (fullName, batchId) =>
      (
        await created(
          call(coaching, 'post', '/students').send({
            fullName,
            courseId: ids.course,
            batchId,
            admissionDate: `${lastMonth.slice(0, 8)}01`,
          }),
        )
      ).id;
    ids.s1 = await student('Ira Fictional', ids.morning);
    ids.s2 = await student('Jai Fictional', ids.evening);

    ids.otherCourse = (await created(call(other, 'post', '/academics/courses').send({ name: 'Other Course' }))).id;
    ids.otherStudent = (
      await created(call(other, 'post', '/students').send({ fullName: 'Kavi Fictional', courseId: ids.otherCourse }))
    ).id;

    const email = `fin-t-${randomUUID().slice(0, 8)}@example.com`;
    await created(
      call(coaching, 'post', '/teachers').send({
        fullName: 'Fictional Teacher Without Fees',
        email,
        permissions: ['academic:view_assigned_classes'],
      }),
    );
    teacher = { instituteId: coaching.instituteId, token: await tenantLogin(email) };
  });

  afterAll(disconnectDatabase);

  describe(`fee categories (${mode})`, () => {
    it('creates, renames and deactivates categories with stale-version and duplicate checks', async () => {
      const tuition = await created(call(coaching, 'post', '/fees/categories').send({ name: 'Tuition' }));
      ids.tuition = tuition.id;
      ids.transport = (
        await created(call(coaching, 'post', '/fees/categories').send({ name: 'Transport', description: 'Bus' }))
      ).id;
      fails(await call(coaching, 'post', '/fees/categories').send({ name: 'tuition' }), 409, 'DUPLICATE_RESOURCE');

      const renamed = ok(
        await call(coaching, 'patch', `/fees/categories/${ids.tuition}`).send({ name: 'Tuition fee', version: 1 }),
      );
      expect(renamed).toMatchObject({ name: 'Tuition fee', version: 2 });
      fails(
        await call(coaching, 'patch', `/fees/categories/${ids.tuition}`).send({ name: 'Old', version: 1 }),
        409,
        'STALE_RESOURCE',
      );
      ok(await call(coaching, 'patch', `/fees/categories/${ids.transport}`).send({ isActive: false, version: 1 }));

      // An inactive category cannot be put on a new invoice.
      fails(
        await call(coaching, 'post', '/fees/invoices').send({
          studentId: ids.s1,
          description: 'Bus pass',
          dueDate: todayInIndia(),
          grossPaise: 50000,
          categoryId: ids.transport,
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const list = ok(await call(coaching, 'get', '/fees/categories'));
      expect(list.map((c) => [c.name, c.isActive])).toEqual([
        ['Transport', false],
        ['Tuition fee', true],
      ]);
    });
  });

  describe(`recurring fees (${mode})`, () => {
    it('validates the schedule and target', async () => {
      const base = {
        name: 'Bad fee',
        amountPaise: 1000,
        frequency: 'MONTHLY',
        dueDay: 10,
        startMonth: month(thisMonth),
      };
      fails(await call(coaching, 'post', '/fees/recurring').send({ ...base, dueDay: 29 }), 400, 'VALIDATION_ERROR');
      fails(
        await call(coaching, 'post', '/fees/recurring').send({ ...base, endMonth: month(lastMonth) }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(coaching, 'post', '/fees/recurring').send({ ...base, courseId: ids.course, batchId: ids.morning }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(coaching, 'post', '/fees/recurring').send({ ...base, batchId: randomUUID() }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('creates monthly, quarterly and back-dated fees', async () => {
      const monthly = await created(
        call(coaching, 'post', '/fees/recurring').send({
          name: 'Morning tuition',
          categoryId: ids.tuition,
          batchId: ids.morning,
          amountPaise: 150000,
          frequency: 'MONTHLY',
          dueDay: 10,
          startMonth: month(thisMonth),
          lateFeePaise: 5000,
        }),
      );
      expect(monthly).toMatchObject({
        batchName: 'Morning',
        categoryName: 'Tuition fee',
        startMonth: thisMonth,
        endMonth: null,
        lastBilledPeriod: null,
      });
      ids.monthly = monthly.id;
      ids.quarterly = (
        await created(
          call(coaching, 'post', '/fees/recurring').send({
            name: 'Lab fee',
            courseId: ids.course,
            amountPaise: 30000,
            frequency: 'QUARTERLY',
            dueDay: 5,
            startMonth: month(thisMonth),
          }),
        )
      ).id;
      // Untargeted: every active student of the branch. Started last month, due on the 1st, so already overdue.
      ids.exam = (
        await created(
          call(coaching, 'post', '/fees/recurring').send({
            name: 'Test series',
            amountPaise: 20000,
            frequency: 'MONTHLY',
            dueDay: 1,
            startMonth: month(lastMonth),
            lateFeePaise: 2500,
          }),
        )
      ).id;
    });

    it('applies targeted and percentage discounts but not one-off student-wide amounts', async () => {
      fails(
        await call(coaching, 'post', '/fees/discounts').send({
          studentId: ids.s1,
          feeStructureId: randomUUID(),
          recurringFeeId: ids.monthly,
          discountType: 'FIXED',
          amountPaise: 100,
          reason: 'Both targets',
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(coaching, 'post', '/fees/discounts').send({
          studentId: ids.s1,
          recurringFeeId: randomUUID(),
          discountType: 'FIXED',
          amountPaise: 100,
          reason: 'Unknown fee',
        }),
        404,
      );
      const discount = (body) => created(call(coaching, 'post', '/fees/discounts').send(body));
      await discount({ studentId: ids.s1, discountType: 'PERCENT', percentBps: 1000, reason: 'Merit scholarship' });
      await discount({
        studentId: ids.s1,
        recurringFeeId: ids.monthly,
        discountType: 'FIXED',
        amountPaise: 10000,
        reason: 'Sibling concession',
      });
      await discount({ studentId: ids.s2, discountType: 'FIXED', amountPaise: 7000, reason: 'One-off waiver' });
      const listed = ok(await call(coaching, 'get', '/fees/discounts').query({ studentId: ids.s1 }));
      expect(listed.find((d) => d.recurringFeeId === ids.monthly)?.recurringFeeName).toBe('Morning tuition');
    });

    it('bills a period once per student, even when two runs race', async () => {
      const runs = await Promise.all([
        call(coaching, 'post', '/fees/recurring/generate').send({ month: month(thisMonth) }),
        call(coaching, 'post', '/fees/recurring/generate').send({ month: month(thisMonth) }),
      ]);
      const results = runs.map((r) => ok(r));
      const createdFor = (feeId) =>
        results.reduce((sum, r) => sum + (r.fees.find((f) => f.recurringFeeId === feeId)?.created ?? 0), 0);
      expect(createdFor(ids.monthly)).toBe(1); // Morning batch: s1 only
      expect(createdFor(ids.quarterly)).toBe(2); // whole course
      expect(createdFor(ids.exam)).toBe(2); // every active student

      const again = ok(await call(coaching, 'post', '/fees/recurring/generate').send({ month: month(thisMonth) }));
      expect(again.created).toBe(0);

      const [tuition] = await invoicesOf(coaching, { recurringFeeId: ids.monthly });
      expect(tuition).toMatchObject({
        studentId: ids.s1,
        billingPeriod: thisMonth,
        categoryId: ids.tuition,
        categoryName: 'Tuition fee',
        dueDate: `${thisMonth.slice(0, 8)}10`,
        grossPaise: 150000,
        discountPaise: 25000, // 10% of 1,500 plus the 100 concession
        status: 'UNPAID',
      });
      const s2Exam = (await invoicesOf(coaching, { recurringFeeId: ids.exam, studentId: ids.s2 }))[0];
      expect(s2Exam.discountPaise).toBe(0); // a student-wide fixed waiver is not repeated every month
      expect(await invoicesOf(coaching, { categoryId: ids.tuition })).toHaveLength(1);
    });

    it('refuses months too far ahead and off-cadence months for one fee', async () => {
      fails(
        await call(coaching, 'post', '/fees/recurring/generate').send({ month: month(addMonths(thisMonth, 2)) }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(coaching, 'post', '/fees/recurring/generate').send({
          month: month(addMonths(thisMonth, 1)),
          recurringFeeId: ids.quarterly,
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const nextMonth = ok(
        await call(coaching, 'post', '/fees/recurring/generate').send({ month: month(addMonths(thisMonth, 1)) }),
      );
      expect(nextMonth.fees.map((f) => f.recurringFeeId).sort()).toEqual([ids.exam, ids.monthly].sort());
    });

    it('back-bills a past month and adds the recurring late fee once', async () => {
      const past = ok(
        await call(coaching, 'post', '/fees/recurring/generate').send({
          month: month(lastMonth),
          recurringFeeId: ids.exam,
        }),
      );
      expect(past.created).toBe(2);
      const first = ok(await call(coaching, 'post', '/fees/invoices/late-fees'));
      expect(first.updated).toBeGreaterThanOrEqual(2);
      const second = ok(await call(coaching, 'post', '/fees/invoices/late-fees'));
      expect(second.updated).toBe(0);
      const overdue = (await invoicesOf(coaching, { recurringFeeId: ids.exam, studentId: ids.s2 })).find(
        (i) => i.billingPeriod === lastMonth,
      );
      expect(overdue.lateFeePaise).toBe(2500);
    });

    it('limits edits: stale versions, end month before billed periods, fixed schedule', async () => {
      const fee = ok(await call(coaching, 'get', `/fees/recurring/${ids.monthly}`));
      expect(fee.lastBilledPeriod).toBe(addMonths(thisMonth, 1));
      expect(fee.invoiceCount).toBe(2);
      fails(
        await call(coaching, 'patch', `/fees/recurring/${ids.monthly}`).send({
          endMonth: month(thisMonth),
          version: fee.version,
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(
        await call(coaching, 'patch', `/fees/recurring/${ids.monthly}`).send({ frequency: 'YEARLY', version: 1 }),
        400,
        'VALIDATION_ERROR',
      );
      const updated = ok(
        await call(coaching, 'patch', `/fees/recurring/${ids.monthly}`).send({
          amountPaise: 160000,
          version: fee.version,
        }),
      );
      expect(updated.amountPaise).toBe(160000);
      fails(
        await call(coaching, 'patch', `/fees/recurring/${ids.monthly}`).send({ amountPaise: 1, version: fee.version }),
        409,
        'STALE_RESOURCE',
      );
      // Billed periods keep the amount they were billed at.
      const [billed] = await invoicesOf(coaching, {
        recurringFeeId: ids.monthly,
        dueFrom: thisMonth,
        dueTo: thisMonth.slice(0, 8) + '28',
      });
      expect(billed.grossPaise).toBe(150000);
    });
  });

  describe(`ledger, dues and summary (${mode})`, () => {
    it('builds a statement whose running balance ends at the outstanding amount', async () => {
      const [tuition] = await invoicesOf(coaching, {
        recurringFeeId: ids.monthly,
        dueFrom: thisMonth,
        dueTo: `${thisMonth.slice(0, 8)}28`,
      });
      const paid = await created(
        call(coaching, 'post', `/fees/invoices/${tuition.id}/payments`).send({ amountPaise: 50000, method: 'UPI' }),
      );
      await created(
        call(coaching, 'post', `/fees/payments/${paid.payment.id}/refunds`).send({
          amountPaise: 10000,
          reason: 'Overcharged bus fee',
        }),
      );
      const adHoc = await created(
        call(coaching, 'post', '/fees/invoices').send({
          studentId: ids.s1,
          description: 'Study material',
          dueDate: todayInIndia(),
          grossPaise: 40000,
          categoryId: ids.tuition,
        }),
      );
      ok(
        await call(coaching, 'post', `/fees/invoices/${adHoc.id}/cancel`).send({ reason: 'Raised twice', version: 1 }),
      );

      const ledger = ok(await call(coaching, 'get', `/fees/students/${ids.s1}/ledger`));
      expect(ledger.student).toMatchObject({ id: ids.s1, fullName: 'Ira Fictional' });
      const types = new Set(ledger.entries.map((e) => e.type));
      for (const type of ['INVOICE', 'DISCOUNT', 'LATE_FEE', 'PAYMENT', 'REFUND', 'CANCELLATION']) {
        expect(types.has(type), type).toBe(true);
      }
      const open = (await invoicesOf(coaching, { studentId: ids.s1 })).filter((i) =>
        ['UNPAID', 'PARTIALLY_PAID'].includes(i.status),
      );
      const outstanding = open.reduce(
        (sum, i) => sum + i.grossPaise - i.discountPaise + i.lateFeePaise - i.paidPaise,
        0,
      );
      expect(ledger.totals.outstandingPaise).toBe(outstanding);
      expect(ledger.entries.at(-1).balancePaise).toBe(outstanding);
      expect(ledger.totals).toMatchObject({ paidPaise: 50000, refundedPaise: 10000 });
      expect(ledger.totals.overduePaise).toBeGreaterThan(0);
    });

    it('lists dues worst first with overdue and search filters', async () => {
      const dues = ok(await call(coaching, 'get', '/fees/dues'));
      expect(dues.map((d) => d.studentId).sort()).toEqual([ids.s1, ids.s2].sort());
      expect(dues[0].overduePaise).toBeGreaterThanOrEqual(dues[1].overduePaise);
      expect(dues.every((d) => d.className.startsWith('NEET Prep'))).toBe(true);
      const found = ok(await call(coaching, 'get', '/fees/dues').query({ search: 'Jai' }));
      expect(found.map((d) => d.studentId)).toEqual([ids.s2]);
      const overdue = ok(await call(coaching, 'get', '/fees/dues').query({ overdueOnly: true }));
      expect(overdue.every((d) => d.overduePaise > 0)).toBe(true);
      const morning = ok(await call(coaching, 'get', '/fees/dues').query({ batchId: ids.morning }));
      expect(morning.map((d) => d.studentId)).toEqual([ids.s1]);
    });

    it('breaks the summary down by category', async () => {
      const summary = ok(
        await call(coaching, 'get', '/fees/summary').query({ from: lastMonth, to: `${thisMonth.slice(0, 8)}28` }),
      );
      const tuition = summary.byCategory.find((c) => c.categoryId === ids.tuition);
      expect(tuition).toMatchObject({ categoryName: 'Tuition fee', collectedPaise: 50000 });
      expect(summary.byCategory.some((c) => c.categoryId === null && c.categoryName === 'Uncategorised')).toBe(true);
    });
  });

  describe(`permissions and isolation (${mode})`, () => {
    it('keeps finance away from staff without the fee permission', async () => {
      fails(await call(teacher, 'get', '/fees/recurring'), 403);
      fails(await call(teacher, 'get', `/fees/students/${ids.s1}/ledger`), 403);
      fails(await call(teacher, 'post', '/fees/recurring/generate').send({ month: month(thisMonth) }), 403);
    });

    it('never shows or bills another institute', async () => {
      fails(await call(other, 'get', `/fees/recurring/${ids.monthly}`), 404);
      fails(await call(other, 'get', `/fees/students/${ids.s1}/ledger`), 404);
      fails(await call(coaching, 'get', `/fees/students/${ids.otherStudent}/ledger`), 404);
      expect(ok(await call(other, 'get', '/fees/categories'))).toEqual([]);
      expect(ok(await call(other, 'get', '/fees/dues'))).toEqual([]);
      const run = ok(await call(other, 'post', '/fees/recurring/generate').send({ month: month(thisMonth) }));
      expect(run).toMatchObject({ created: 0, fees: [] });
      // A category of one institute cannot be used by another.
      fails(
        await call(other, 'post', '/fees/invoices').send({
          studentId: ids.otherStudent,
          description: 'Tuition',
          dueDate: todayInIndia(),
          grossPaise: 1000,
          categoryId: ids.tuition,
        }),
        400,
        'VALIDATION_ERROR',
      );
    });
  });
};
