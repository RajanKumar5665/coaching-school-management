import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { requireStudent } from '../student/student.service.js';
import { feeLedgerRepository } from './fee-ledger.repository.js';
import { feeRecurringRepository as repo } from './fee-recurring.repository.js';
import {
  addMonths,
  computeDiscountTotal,
  dueDateFor,
  isBillingPeriod,
  periodEnd,
  periodLabel,
  toPeriod,
} from './fee.helper.js';

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = (what) =>
  new AppError(`${what} changed. Reload and try again.`, { statusCode: 409, code: ERROR_CODES.STALE_RESOURCE });
const conflict = (message) => new AppError(message, { statusCode: 409, code: ERROR_CODES.INVALID_STATE_TRANSITION });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });

const audit = (instituteId, actor, ctx, action, resourceType, resourceId, metadata = {}) =>
  recordAudit({
    instituteId,
    actor,
    action,
    resourceType,
    resourceId,
    ipAddress: ctx?.ipAddress || null,
    userAgent: ctx?.userAgent || null,
    metadata,
  });
const userAudit = (ctx, ...rest) => audit(ctx.instituteId, `user:${ctx.userId}`, ctx, ...rest);

/** A category given on a fee or invoice must exist and be active. Call inside a transaction. */
export const assertActiveCategory = async (instituteId, categoryId) => {
  if (!categoryId) return;
  const category = await repo.findCategory(instituteId, categoryId);
  if (!category) throw invalid('Referenced fee category does not exist in this institute.');
  if (!category.isActive) throw conflict(`Fee category "${category.name}" is inactive.`);
};

// Categories -------------------------------------------------------------------

export const listCategories = async (ctx) => withTenantContext(ctx, () => repo.listCategories(ctx.instituteId));

export const createCategory = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const category = await repo.createCategory(ctx.instituteId, payload);
    await userAudit(ctx, 'FEE_CATEGORY_CREATED', 'fee_category', category.id, { name: category.name });
    return category;
  });

export const updateCategory = async (ctx, categoryId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const updated = await repo.updateCategory(ctx.instituteId, categoryId, changes, version);
    if (!updated) {
      if (!(await repo.findCategory(ctx.instituteId, categoryId))) throw notFound('Fee category');
      throw stale('Fee category');
    }
    await userAudit(ctx, 'FEE_CATEGORY_UPDATED', 'fee_category', categoryId, changes);
    return updated;
  });

// Recurring fees -----------------------------------------------------------------

const withBillingInfo = async (instituteId, fees) => {
  if (fees.length === 0) return fees;
  const last = new Map(
    (
      await repo.lastBilledPeriods(
        instituteId,
        fees.map((f) => f.id),
      )
    ).map((r) => [r.recurringFeeId, r]),
  );
  return fees.map((f) => ({
    ...f,
    lastBilledPeriod: last.get(f.id)?.lastPeriod ?? null,
    invoiceCount: last.get(f.id)?.invoiceCount ?? 0,
  }));
};

export const listRecurringFees = async (ctx, query) =>
  withTenantContext(ctx, async () => {
    const page = await repo.paginateRecurring(ctx.instituteId, query);
    return { ...page, items: await withBillingInfo(ctx.instituteId, page.items) };
  });

export const getRecurringFee = async (ctx, recurringFeeId) =>
  withTenantContext(ctx, async () => {
    const fee = await repo.findRecurring(ctx.instituteId, recurringFeeId);
    if (!fee) throw notFound('Recurring fee');
    return (await withBillingInfo(ctx.instituteId, [fee]))[0];
  });

export const createRecurringFee = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    await assertLiveReferences(ctx.instituteId, {
      standardId: payload.standardId,
      courseId: payload.courseId,
      batchId: payload.batchId,
    });
    await assertActiveCategory(ctx.instituteId, payload.categoryId);
    const fee = await repo.createRecurring(ctx.instituteId, {
      ...payload,
      startMonth: toPeriod(payload.startMonth),
      endMonth: payload.endMonth ? toPeriod(payload.endMonth) : null,
    });
    await userAudit(ctx, 'RECURRING_FEE_CREATED', 'recurring_fee', fee.id, {
      name: fee.name,
      amountPaise: fee.amountPaise,
      frequency: fee.frequency,
    });
    return { ...fee, lastBilledPeriod: null, invoiceCount: 0 };
  });

/**
 * Name, category, amount, due day, end month, late fee and the active switch may change; the target, cadence and
 * start month may not (they define which periods were billed). New amounts apply to periods billed afterwards.
 */
export const updateRecurringFee = async (ctx, recurringFeeId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findRecurring(ctx.instituteId, recurringFeeId);
    if (!current) throw notFound('Recurring fee');
    if (Object.hasOwn(changes, 'categoryId')) await assertActiveCategory(ctx.instituteId, changes.categoryId);
    if (changes.endMonth) {
      changes.endMonth = toPeriod(changes.endMonth);
      if (changes.endMonth < current.startMonth) throw invalid('The last month cannot be before the first month.');
      const [billing] = await repo.lastBilledPeriods(ctx.instituteId, [recurringFeeId]);
      if (billing?.lastPeriod && changes.endMonth < billing.lastPeriod) {
        throw conflict(
          `Periods up to ${billing.lastPeriod.slice(0, 7)} are already billed; end on or after that month.`,
        );
      }
    }
    const updated = await repo.updateRecurring(ctx.instituteId, recurringFeeId, changes, version);
    if (!updated) throw stale('Recurring fee');
    await userAudit(ctx, 'RECURRING_FEE_UPDATED', 'recurring_fee', recurringFeeId, changes);
    return (await withBillingInfo(ctx.instituteId, [updated]))[0];
  });

/**
 * Bills one period for every active recurring fee due then (or one fee). Runs inside the caller's tenant
 * transaction, so it serves both staff requests and the scheduled script. Safe to repeat.
 */
export const billRecurringPeriod = async (instituteId, period, { recurringFeeId } = {}) => {
  const fees = (await repo.listActiveRecurringFor(instituteId, period, recurringFeeId)).filter((f) =>
    isBillingPeriod(f, period),
  );
  const results = [];
  for (const fee of fees) {
    const targets = await repo.targetStudentIds(instituteId, fee, periodEnd(period, fee.frequency));
    let created = 0;
    if (targets.length > 0) {
      const discounts = Map.groupBy(await repo.discountsForRecurring(instituteId, fee.id, targets), (d) => d.studentId);
      const label = periodLabel(period, fee.frequency);
      const invoices = targets.map((studentId) => {
        const discount = computeDiscountTotal(fee.amountPaise, discounts.get(studentId) ?? []);
        return {
          student_id: studentId,
          recurring_fee_id: fee.id,
          billing_period: period,
          category_id: fee.categoryId,
          description: `${fee.name} – ${label}`,
          due_date: dueDateFor(period, fee.dueDay),
          gross_paise: fee.amountPaise,
          discount_paise: discount,
          status: discount === fee.amountPaise ? 'PAID' : 'UNPAID',
        };
      });
      created = (await repo.insertRecurringInvoices(instituteId, invoices)).length;
    }
    results.push({
      recurringFeeId: fee.id,
      name: fee.name,
      period,
      students: targets.length,
      created,
      skipped: targets.length - created,
    });
  }
  return results;
};

/** Staff may bill any month up to next month (advance billing), never further ahead. */
export const generateRecurringDues = async (ctx, { month, recurringFeeId }) =>
  withTenantContext(ctx, async () => {
    const period = toPeriod(month);
    const latest = addMonths(toPeriod(todayInIndia()), 1);
    if (period > latest) throw invalid(`Dues can be generated up to ${latest.slice(0, 7)}.`);
    if (recurringFeeId) {
      const fee = await repo.findRecurring(ctx.instituteId, recurringFeeId);
      if (!fee) throw notFound('Recurring fee');
      if (!fee.isActive) throw conflict(`"${fee.name}" is inactive.`);
      if (!isBillingPeriod(fee, period)) throw conflict(`"${fee.name}" does not bill ${period.slice(0, 7)}.`);
    }
    const fees = await billRecurringPeriod(ctx.instituteId, period, { recurringFeeId });
    const created = fees.reduce((sum, f) => sum + f.created, 0);
    await userAudit(ctx, 'RECURRING_DUES_GENERATED', 'recurring_fee', recurringFeeId ?? null, {
      period,
      fees: fees.length,
      created,
    });
    return { period, created, fees };
  });

/** Scheduled run for one institute (current month), recorded as a system action. Inside a tenant transaction. */
export const billCurrentPeriodAsSystem = async (instituteId, actor) => {
  const period = toPeriod(todayInIndia());
  const fees = await billRecurringPeriod(instituteId, period);
  const created = fees.reduce((sum, f) => sum + f.created, 0);
  if (created > 0) {
    await audit(instituteId, actor, null, 'RECURRING_DUES_GENERATED', 'recurring_fee', null, {
      period,
      fees: fees.length,
      created,
    });
  }
  return created;
};

// Ledger and dues ------------------------------------------------------------------

export const getStudentLedger = async (ctx, studentId) =>
  withTenantContext(ctx, async () => {
    const student = await requireStudent(ctx, studentId);
    // One transaction client: run the two reads one after the other.
    const entries = await feeLedgerRepository.ledgerEntries(ctx.instituteId, studentId);
    const totals = await feeLedgerRepository.ledgerTotals(ctx.instituteId, studentId, todayInIndia());
    return {
      student: {
        id: student.id,
        fullName: student.fullName,
        studentCode: student.studentCode,
      },
      totals,
      entries,
    };
  });

export const listDues = async (ctx, query) =>
  withTenantContext(ctx, () => feeLedgerRepository.paginateDues(ctx.instituteId, { ...query, today: todayInIndia() }));

/** Per-category figures for the summary period. Inside the caller's transaction. */
export const categoryBreakdown = (instituteId, range) => feeLedgerRepository.categoryBreakdown(instituteId, range);
