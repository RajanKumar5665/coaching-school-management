import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { requireStudent } from '../student/student.service.js';
import { computeDiscountTotal, netPayable, splitDiscount, statusForPaid } from './fee.helper.js';
import { feeRecurringRepository } from './fee-recurring.repository.js';
import { assertActiveCategory, categoryBreakdown } from './fee-recurring.service.js';
import { feeRepository } from './fee.repository.js';

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = (what) =>
  new AppError(`${what} changed. Reload and try again.`, { statusCode: 409, code: ERROR_CODES.STALE_RESOURCE });

const audit = (ctx, action, resourceType, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType,
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

// Structures -----------------------------------------------------------------

export const createStructure = async (ctx, { installments, ...structure }) =>
  withTenantContext(ctx, async () => {
    await assertLiveReferences(ctx.instituteId, {
      academicSessionId: structure.academicSessionId,
      standardId: structure.standardId,
      courseId: structure.courseId,
    });
    await assertActiveCategory(ctx.instituteId, structure.categoryId);
    const totalPaise = installments.reduce((sum, i) => sum + i.amountPaise, 0);
    const created = await feeRepository.createStructure(ctx.instituteId, { ...structure, totalPaise });
    const rows = await feeRepository.createInstallments(ctx.instituteId, created.id, installments);
    await audit(ctx, 'FEE_STRUCTURE_CREATED', 'fee_structure', created.id, { name: created.name, totalPaise });
    return { ...created, installments: rows };
  });

export const listStructures = async (ctx, query) =>
  withTenantContext(ctx, () => feeRepository.paginateStructures(ctx.instituteId, query));

export const getStructure = async (ctx, structureId) =>
  withTenantContext(ctx, async () => {
    const structure = await feeRepository.findStructure(ctx.instituteId, structureId);
    if (!structure) throw notFound('Fee structure');
    return { ...structure, installments: await feeRepository.listInstallments(ctx.instituteId, structureId) };
  });

export const updateStructure = async (ctx, structureId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const updated = await feeRepository.updateStructure(ctx.instituteId, structureId, changes, version);
    if (!updated) throw stale('Fee structure');
    await audit(ctx, 'FEE_STRUCTURE_UPDATED', 'fee_structure', structureId, changes);
    return updated;
  });

// Discounts ------------------------------------------------------------------

export const createDiscount = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    await requireStudent(ctx, payload.studentId);
    if (payload.feeStructureId && !(await feeRepository.findStructure(ctx.instituteId, payload.feeStructureId))) {
      throw notFound('Fee structure');
    }
    if (
      payload.recurringFeeId &&
      !(await feeRecurringRepository.findRecurring(ctx.instituteId, payload.recurringFeeId))
    ) {
      throw notFound('Recurring fee');
    }
    const discount = await feeRepository.createDiscount(ctx.instituteId, payload, ctx.memberId);
    await audit(ctx, 'FEE_DISCOUNT_GRANTED', 'student_fee_discount', discount.id, {
      studentId: payload.studentId,
      discountType: payload.discountType,
      amountPaise: payload.amountPaise ?? null,
      percentBps: payload.percentBps ?? null,
    });
    return discount;
  });

export const listDiscounts = async (ctx, { studentId }) =>
  withTenantContext(ctx, () => feeRepository.listDiscounts(ctx.instituteId, studentId));

// Invoices -------------------------------------------------------------------

/**
 * Generates one invoice per installment for each targeted active student. Discounts apply to the
 * structure total and are split across installments. Safe to re-run: already-invoiced installments are skipped.
 */
export const generateInvoices = async (ctx, structureId, { studentIds }) =>
  withTenantContext(ctx, async () => {
    const structure = await feeRepository.findStructure(ctx.instituteId, structureId);
    if (!structure) throw notFound('Fee structure');
    if (!structure.isActive) {
      throw new AppError('Fee structure is inactive.', { statusCode: 409, code: ERROR_CODES.INVALID_STATE_TRANSITION });
    }
    const installments = await feeRepository.listInstallments(ctx.instituteId, structureId);
    const targets = await feeRepository.targetStudentIds(ctx.instituteId, structure, studentIds ?? null);
    if (studentIds && targets.length !== studentIds.length) {
      throw new AppError('Some students are not active or not covered by this fee structure.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    if (targets.length === 0) return { created: 0, skipped: 0, students: 0 };

    const discountRows = await feeRepository.discountsForStructure(ctx.instituteId, structureId, targets);
    const byStudent = Map.groupBy(discountRows, (d) => d.studentId);
    const amounts = installments.map((i) => i.amountPaise);

    const invoices = targets.flatMap((studentId) => {
      const discountTotal = computeDiscountTotal(structure.totalPaise, byStudent.get(studentId) ?? []);
      const shares = splitDiscount(amounts, discountTotal);
      return installments.map((inst, idx) => ({
        student_id: studentId,
        fee_structure_id: structureId,
        installment_id: inst.id,
        category_id: structure.categoryId,
        description: `${structure.name} – ${inst.label}`,
        due_date: inst.dueDate,
        gross_paise: inst.amountPaise,
        discount_paise: shares[idx],
        status: shares[idx] === inst.amountPaise ? 'PAID' : 'UNPAID',
      }));
    });

    const created = await feeRepository.insertInvoices(ctx.instituteId, invoices);
    await audit(ctx, 'FEE_INVOICES_GENERATED', 'fee_structure', structureId, {
      students: targets.length,
      created: created.length,
      skipped: invoices.length - created.length,
    });
    return { students: targets.length, created: created.length, skipped: invoices.length - created.length };
  });

export const createInvoice = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    await requireStudent(ctx, payload.studentId);
    await assertActiveCategory(ctx.instituteId, payload.categoryId);
    const invoice = await feeRepository.createAdHocInvoice(ctx.instituteId, payload);
    await audit(ctx, 'INVOICE_CREATED', 'invoice', invoice.id, {
      invoiceNumber: invoice.invoiceNumber,
      grossPaise: invoice.grossPaise,
    });
    return invoice;
  });

export const listInvoices = async (ctx, query) =>
  withTenantContext(ctx, () => feeRepository.paginateInvoices(ctx.instituteId, query));

export const getInvoice = async (ctx, invoiceId) =>
  withTenantContext(ctx, async () => {
    const invoice = await feeRepository.findInvoice(ctx.instituteId, invoiceId);
    if (!invoice) throw notFound('Invoice');
    const institute = await feeRepository.findLetterhead(ctx.instituteId);
    const payments = await feeRepository.listInvoicePayments(ctx.instituteId, invoiceId);
    return {
      ...invoice,
      netPaise: netPayable(invoice),
      balancePaise: netPayable(invoice) - invoice.paidPaise,
      institute,
      payments,
    };
  });

export const cancelInvoice = async (ctx, invoiceId, { reason, version }) =>
  withTenantContext(ctx, async () => {
    const cancelled = await feeRepository.cancelInvoice(ctx.instituteId, invoiceId, reason, version);
    if (!cancelled) {
      throw new AppError('Only unpaid invoices at the current version can be cancelled.', {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    await audit(ctx, 'INVOICE_CANCELLED', 'invoice', invoiceId, { reason });
    return cancelled;
  });

/** Scheduled late fees for one institute, recorded as a system action. Inside a tenant transaction. */
export const applyLateFeesAsSystem = async (instituteId, actor) => {
  const rows = await feeRepository.applyLateFees(instituteId, todayInIndia());
  if (rows.length > 0) {
    await recordAudit({
      instituteId,
      actor,
      action: 'LATE_FEES_APPLIED',
      resourceType: 'invoice',
      resourceId: null,
      metadata: { invoices: rows.length },
    });
  }
  return rows.length;
};

export const applyLateFees = async (ctx) =>
  withTenantContext(ctx, async () => {
    const rows = await feeRepository.applyLateFees(ctx.instituteId, todayInIndia());
    if (rows.length > 0) {
      await audit(ctx, 'LATE_FEES_APPLIED', 'invoice', null, { invoices: rows.length });
    }
    return { updated: rows.length };
  });

// Payments -------------------------------------------------------------------

/**
 * Records an offline payment. The invoice row is locked first, so concurrent payments against one
 * invoice serialise and can never exceed its balance (the DB CHECK is the final backstop).
 */
export const recordPayment = async (ctx, invoiceId, { amountPaise, method, reference, paidAt }) =>
  withTenantContext(ctx, async () => {
    const invoice = await feeRepository.lockInvoice(ctx.instituteId, invoiceId);
    if (!invoice) throw notFound('Invoice');
    if (invoice.status === 'CANCELLED' || invoice.status === 'PAID') {
      throw new AppError(`Invoice is ${invoice.status.toLowerCase()}.`, {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    const balance = netPayable(invoice) - invoice.paidPaise;
    if (amountPaise > balance) {
      throw new AppError(`Payment exceeds the outstanding balance of ${balance} paise.`, {
        statusCode: 409,
        code: ERROR_CODES.PAYMENT_EXCEEDS_BALANCE,
      });
    }

    const payment = await feeRepository.insertPayment(ctx.instituteId, {
      invoiceId,
      studentId: invoice.studentId,
      amountPaise,
      method,
      reference,
      paidAt: paidAt ? new Date(paidAt).toISOString() : null,
      recordedBy: ctx.memberId,
    });
    const paid = invoice.paidPaise + amountPaise;
    const updated = await feeRepository.setInvoicePaid(ctx.instituteId, invoiceId, paid, statusForPaid(invoice, paid));
    const receipt = await feeRepository.insertReceipt(ctx.instituteId, payment.id);
    await audit(ctx, 'FEE_PAYMENT_RECORDED', 'payment_transaction', payment.id, {
      invoiceNumber: invoice.invoiceNumber,
      receiptNumber: receipt.receiptNumber,
      amountPaise,
      method,
    });
    return { payment, receipt, invoice: updated };
  });

/** Refunds part or all of a payment. Lock order: invoice first, matching recordPayment. */
export const refundPayment = async (ctx, paymentId, { amountPaise, reason }) =>
  withTenantContext(ctx, async () => {
    const payment = await feeRepository.findPaymentWithRefunds(ctx.instituteId, paymentId);
    if (!payment) throw notFound('Payment');
    const invoice = await feeRepository.lockInvoice(ctx.instituteId, payment.invoiceId);
    const fresh = await feeRepository.findPaymentWithRefunds(ctx.instituteId, paymentId);
    const refundable = fresh.amountPaise - fresh.refundedPaise;
    if (amountPaise > refundable) {
      throw new AppError(`Refund exceeds the refundable amount of ${refundable} paise.`, {
        statusCode: 409,
        code: ERROR_CODES.PAYMENT_EXCEEDS_BALANCE,
      });
    }
    const refund = await feeRepository.insertRefund(ctx.instituteId, {
      paymentId,
      amountPaise,
      reason,
      refundedBy: ctx.memberId,
    });
    const paid = invoice.paidPaise - amountPaise;
    const updated = await feeRepository.setInvoicePaid(ctx.instituteId, invoice.id, paid, statusForPaid(invoice, paid));
    await audit(ctx, 'FEE_PAYMENT_REFUNDED', 'fee_refund', refund.id, { paymentId, amountPaise, reason });
    return { refund, invoice: updated };
  });

export const listPayments = async (ctx, query) =>
  withTenantContext(ctx, () => feeRepository.paginatePayments(ctx.instituteId, query));

export const getReceipt = async (ctx, receiptId) =>
  withTenantContext(ctx, async () => {
    const receipt = await feeRepository.findReceipt(ctx.instituteId, receiptId);
    if (!receipt) throw notFound('Receipt');
    return receipt;
  });

export const getFeeSummary = async (ctx, { from, to }) =>
  withTenantContext(ctx, async () => ({
    ...(await feeRepository.summary(ctx.instituteId, { from, to, today: todayInIndia() })),
    byCategory: await categoryBreakdown(ctx.instituteId, { from, to }),
  }));
