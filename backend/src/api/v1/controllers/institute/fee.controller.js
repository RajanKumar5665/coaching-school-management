import * as feeOnline from '../../../../modules/fee/fee-online.service.js';
import * as feeRecurring from '../../../../modules/fee/fee-recurring.service.js';
import * as fees from '../../../../modules/fee/fee.service.js';
import { respond } from './context.js';

export const createStructure = respond((ctx, req) => fees.createStructure(ctx, req.body), {
  status: 201,
  message: 'Fee structure created.',
});
export const listStructures = respond((ctx, req) => fees.listStructures(ctx, req.query), {
  message: 'Fee structures retrieved.',
});
export const getStructure = respond((ctx, req) => fees.getStructure(ctx, req.params.structureId), {
  message: 'Fee structure retrieved.',
});
export const updateStructure = respond((ctx, req) => fees.updateStructure(ctx, req.params.structureId, req.body), {
  message: 'Fee structure updated.',
});
export const generateInvoices = respond((ctx, req) => fees.generateInvoices(ctx, req.params.structureId, req.body), {
  message: 'Invoices generated.',
});
export const createDiscount = respond((ctx, req) => fees.createDiscount(ctx, req.body), {
  status: 201,
  message: 'Discount granted.',
});
export const listDiscounts = respond((ctx, req) => fees.listDiscounts(ctx, req.query), {
  message: 'Discounts retrieved.',
});
export const createInvoice = respond((ctx, req) => fees.createInvoice(ctx, req.body), {
  status: 201,
  message: 'Invoice created.',
});
export const listInvoices = respond((ctx, req) => fees.listInvoices(ctx, req.query), {
  message: 'Invoices retrieved.',
});
export const getInvoice = respond((ctx, req) => fees.getInvoice(ctx, req.params.invoiceId), {
  message: 'Invoice retrieved.',
});
export const cancelInvoice = respond((ctx, req) => fees.cancelInvoice(ctx, req.params.invoiceId, req.body), {
  message: 'Invoice cancelled.',
});
export const applyLateFees = respond((ctx) => fees.applyLateFees(ctx), { message: 'Late fees applied.' });
export const recordPayment = respond((ctx, req) => fees.recordPayment(ctx, req.params.invoiceId, req.body), {
  status: 201,
  message: 'Payment recorded.',
});
export const refundPayment = respond((ctx, req) => fees.refundPayment(ctx, req.params.paymentId, req.body), {
  status: 201,
  message: 'Refund recorded.',
});
export const listPayments = respond((ctx, req) => fees.listPayments(ctx, req.query), {
  message: 'Payments retrieved.',
});
export const getReceipt = respond((ctx, req) => fees.getReceipt(ctx, req.params.receiptId), {
  message: 'Receipt retrieved.',
});
export const summary = respond((ctx, req) => fees.getFeeSummary(ctx, req.query), { message: 'Fee summary retrieved.' });

export const createOnlineOrder = respond((ctx, req) => feeOnline.createFeeOrder(ctx, req.params.invoiceId, req.body), {
  status: 201,
  message: 'Online payment order created.',
});
export const listOnlineOrders = respond((ctx, req) => feeOnline.listFeeOrders(ctx, req.params.invoiceId), {
  message: 'Online payment orders retrieved.',
});
export const verifyOnlineOrder = respond(
  (ctx, req) => feeOnline.verifyFeeOrderPayment(ctx, req.params.orderId, req.body),
  { message: 'Online payment verified.' },
);

// Phase 6: categories, recurring fees, ledger and dues
export const listCategories = respond((ctx) => feeRecurring.listCategories(ctx), {
  message: 'Fee categories retrieved.',
});
export const createCategory = respond((ctx, req) => feeRecurring.createCategory(ctx, req.body), {
  status: 201,
  message: 'Fee category created.',
});
export const updateCategory = respond((ctx, req) => feeRecurring.updateCategory(ctx, req.params.categoryId, req.body), {
  message: 'Fee category updated.',
});
export const listRecurringFees = respond((ctx, req) => feeRecurring.listRecurringFees(ctx, req.query), {
  message: 'Recurring fees retrieved.',
});
export const createRecurringFee = respond((ctx, req) => feeRecurring.createRecurringFee(ctx, req.body), {
  status: 201,
  message: 'Recurring fee created.',
});
export const getRecurringFee = respond((ctx, req) => feeRecurring.getRecurringFee(ctx, req.params.recurringFeeId), {
  message: 'Recurring fee retrieved.',
});
export const updateRecurringFee = respond(
  (ctx, req) => feeRecurring.updateRecurringFee(ctx, req.params.recurringFeeId, req.body),
  { message: 'Recurring fee updated.' },
);
export const generateRecurringDues = respond((ctx, req) => feeRecurring.generateRecurringDues(ctx, req.body), {
  message: 'Dues generated.',
});
export const listDues = respond((ctx, req) => feeRecurring.listDues(ctx, req.query), { message: 'Dues retrieved.' });
export const studentLedger = respond((ctx, req) => feeRecurring.getStudentLedger(ctx, req.params.studentId), {
  message: 'Student ledger retrieved.',
});
