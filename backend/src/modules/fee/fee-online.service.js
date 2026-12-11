import {
  withDetachedCentralTransaction,
  withDetachedRoutedTransaction,
  withTenantContext,
} from '../../database/transaction.js';
import {
  createRazorpayOrder,
  getRazorpayPublicKeyId,
  verifyCheckoutSignature,
} from '../../integrations/payment/razorpay.integration.js';
import { env } from '../../config/env.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { SETTLEMENT_OUTCOME } from '../billing/billing.constants.js';
import { netPayable, statusForPaid } from './fee.helper.js';
import { feeOnlineRepository } from './fee-online.repository.js';
import { feeRepository } from './fee.repository.js';

/**
 * Online fee payments through Razorpay (SRS: "online fee payment"). Money is integer paise end to end.
 *
 * - The order and its settlement live in the institute's own store (shared or dedicated database).
 * - A central route (provider order id -> institute) lets the platform webhook find that store.
 * - Settlement is idempotent: the order row is locked, a PAID order is returned unchanged, and
 *   payment_transactions.provider_payment_id is UNIQUE.
 * - The checkout callback (signature-verified) and the webhook may both arrive; whichever is first settles.
 */

export const FEE_ORDER_NEEDS_REVIEW = 'NEEDS_REVIEW';

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

const signatureInvalid = () =>
  new AppError('Payment signature verification failed.', {
    statusCode: 400,
    code: ERROR_CODES.PAYMENT_SIGNATURE_INVALID,
  });

const audit = ({ instituteId, actor, ipAddress = null, userAgent = null }, action, resourceId, metadata) =>
  recordAudit({
    instituteId,
    actor,
    action,
    resourceType: 'fee_payment_order',
    resourceId,
    ipAddress,
    userAgent,
    metadata,
  });

const assertPayable = (invoice, amountPaise) => {
  if (!invoice) throw notFound('Invoice');
  if (invoice.status === 'CANCELLED' || invoice.status === 'PAID') {
    throw new AppError(`Invoice is ${invoice.status.toLowerCase()}.`, {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  const balance = netPayable(invoice) - invoice.paidPaise;
  const amount = amountPaise ?? balance;
  if (amount <= 0 || amount > balance) {
    throw new AppError(`Amount must be between 1 and the outstanding balance of ${balance} paise.`, {
      statusCode: 409,
      code: ERROR_CODES.PAYMENT_EXCEEDS_BALANCE,
    });
  }
  return amount;
};

/**
 * Creates a Razorpay order for an invoice's outstanding balance (or part of it). The provider call runs
 * outside any transaction; the route is stored centrally before the tenant order so a webhook can never
 * arrive for an order the platform cannot route.
 */
export const createFeeOrder = async (ctx, invoiceId, { amountPaise } = {}) => {
  const quote = await withTenantContext(ctx, async () => {
    const invoice = await feeRepository.findInvoice(ctx.instituteId, invoiceId);
    return { invoice, amount: assertPayable(invoice, amountPaise) };
  });

  const providerOrder = await createRazorpayOrder({
    amountPaise: quote.amount,
    receipt: `fee-${quote.invoice.invoiceNumber}`.slice(0, 40),
    notes: { instituteId: ctx.instituteId, invoiceId },
  });

  await withDetachedCentralTransaction(ctx.instituteId, `user:${ctx.userId}`, () =>
    feeOnlineRepository.insertRoute(ctx.instituteId, providerOrder.providerOrderId),
  );

  const order = await withTenantContext(ctx, async () => {
    // Re-check under the invoice lock: a cash payment may have landed while the provider was called.
    assertPayable(await feeRepository.lockInvoice(ctx.instituteId, invoiceId), quote.amount);
    const created = await feeOnlineRepository.createOrder(ctx.instituteId, {
      invoiceId,
      studentId: quote.invoice.studentId,
      providerOrderId: providerOrder.providerOrderId,
      amountPaise: quote.amount,
      createdBy: ctx.memberId,
    });
    await audit({ ...ctx, actor: `user:${ctx.userId}` }, 'FEE_ONLINE_ORDER_CREATED', created.id, {
      invoiceNumber: quote.invoice.invoiceNumber,
      amountPaise: quote.amount,
    });
    return created;
  });

  return {
    order,
    checkout: {
      keyId: getRazorpayPublicKeyId(),
      orderId: order.providerOrderId,
      amountPaise: order.amountPaise,
      currency: 'INR',
      name: env.APP_NAME,
      description: `Fee invoice ${quote.invoice.invoiceNumber}`,
      prefill: { name: quote.invoice.studentName ?? undefined },
    },
  };
};

export const listFeeOrders = (ctx, invoiceId) =>
  withTenantContext(ctx, async () => {
    if (!(await feeRepository.findInvoice(ctx.instituteId, invoiceId))) throw notFound('Invoice');
    return feeOnlineRepository.listForInvoice(ctx.instituteId, invoiceId);
  });

/**
 * Settles a captured payment inside the caller's tenant transaction. Returns { outcome, ... }.
 * amountPaise null = checkout callback (amount fixed by the order); a number = provider-reported amount.
 */
const settleInTenant = async ({ instituteId, providerOrderId, providerPaymentId, amountPaise, actor, source }) => {
  const order = await feeOnlineRepository.lockByProviderOrderId(instituteId, providerOrderId);
  if (!order) return { outcome: SETTLEMENT_OUTCOME.UNKNOWN_ORDER };
  if (order.status === 'PAID') return { outcome: SETTLEMENT_OUTCOME.ALREADY_PAID, order };
  const auditCtx = { instituteId, actor };
  if (amountPaise !== null && amountPaise !== order.amountPaise) {
    await audit(auditCtx, 'FEE_ONLINE_PAYMENT_AMOUNT_MISMATCH', order.id, {
      expectedPaise: order.amountPaise,
      receivedPaise: amountPaise,
      source,
    });
    return { outcome: SETTLEMENT_OUTCOME.AMOUNT_MISMATCH, order };
  }

  const invoice = await feeRepository.lockInvoice(instituteId, order.invoiceId);
  const balance = invoice ? netPayable(invoice) - invoice.paidPaise : 0;
  if (!invoice || invoice.status === 'CANCELLED' || order.amountPaise > balance) {
    // Money was captured but the invoice can no longer take it (cancelled or paid another way meanwhile).
    const reason = 'Captured after the invoice was settled or cancelled; refund through Razorpay.';
    const flagged = await feeOnlineRepository.markFailed(instituteId, order.id, reason);
    await audit(auditCtx, 'FEE_ONLINE_PAYMENT_NEEDS_REVIEW', order.id, { providerPaymentId, balance, source });
    return { outcome: FEE_ORDER_NEEDS_REVIEW, order: flagged ?? order };
  }

  const payment = await feeOnlineRepository.insertProviderPayment(instituteId, {
    invoiceId: order.invoiceId,
    studentId: order.studentId,
    amountPaise: order.amountPaise,
    providerPaymentId,
    recordedBy: order.createdBy,
  });
  const paid = invoice.paidPaise + order.amountPaise;
  const updatedInvoice = await feeRepository.setInvoicePaid(
    instituteId,
    invoice.id,
    paid,
    statusForPaid(invoice, paid),
  );
  const receipt = await feeRepository.insertReceipt(instituteId, payment.id);
  const paidOrder = await feeOnlineRepository.markPaid(instituteId, order.id, payment.id);
  await audit(auditCtx, 'FEE_ONLINE_PAYMENT_CAPTURED', order.id, {
    invoiceNumber: invoice.invoiceNumber,
    receiptNumber: receipt.receiptNumber,
    amountPaise: order.amountPaise,
    providerPaymentId,
    source,
  });
  return { outcome: SETTLEMENT_OUTCOME.SETTLED, order: paidOrder, payment, receipt, invoice: updatedInvoice };
};

/** Checkout callback (Razorpay handler response), verified with the key secret before anything is written. */
export const verifyFeeOrderPayment = async (ctx, orderId, body) => {
  const order = await withTenantContext(ctx, () => feeOnlineRepository.findOrder(ctx.instituteId, orderId));
  if (!order) throw notFound('Payment order');
  if (order.providerOrderId !== body.razorpayOrderId) throw signatureInvalid();
  if (
    !verifyCheckoutSignature({
      providerOrderId: body.razorpayOrderId,
      providerPaymentId: body.razorpayPaymentId,
      signature: body.razorpaySignature,
    })
  ) {
    throw signatureInvalid();
  }
  const result = await withTenantContext(ctx, () =>
    settleInTenant({
      instituteId: ctx.instituteId,
      providerOrderId: body.razorpayOrderId,
      providerPaymentId: body.razorpayPaymentId,
      amountPaise: null,
      actor: `user:${ctx.userId}`,
      source: 'checkout',
    }),
  );
  return {
    outcome: result.outcome,
    order: result.order,
    receipt: result.receipt ?? null,
    invoice: result.invoice ?? null,
  };
};

/**
 * Webhook routing for fee orders (called by the platform webhook inside its operator transaction).
 * Returns null when the provider order is not a fee order. Errors propagate so the platform transaction
 * rolls back and the provider retries the event.
 */
export const settleFeeOrderFromWebhook = async ({ providerOrderId, providerPaymentId, amountPaise, actor, source }) => {
  const instituteId = await feeOnlineRepository.findRoute(providerOrderId);
  if (!instituteId) return null;
  return withDetachedRoutedTransaction(instituteId, actor, () =>
    settleInTenant({ instituteId, providerOrderId, providerPaymentId, amountPaise, actor, source }),
  );
};

/** payment.failed for a fee order: records the reason on a still-open order. Null when not a fee order. */
export const failFeeOrderFromWebhook = async ({ providerOrderId, reason, actor }) => {
  const instituteId = await feeOnlineRepository.findRoute(providerOrderId);
  if (!instituteId) return null;
  return withDetachedRoutedTransaction(instituteId, actor, async () => {
    const order = await feeOnlineRepository.lockByProviderOrderId(instituteId, providerOrderId);
    if (!order) return SETTLEMENT_OUTCOME.IGNORED;
    const failed = await feeOnlineRepository.markFailed(instituteId, order.id, reason);
    if (!failed) return SETTLEMENT_OUTCOME.IGNORED;
    await audit({ instituteId, actor }, 'FEE_ONLINE_PAYMENT_FAILED', order.id, { reason });
    return SETTLEMENT_OUTCOME.MARKED_FAILED;
  });
};
