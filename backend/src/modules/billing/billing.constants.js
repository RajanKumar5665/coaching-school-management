export const SETTLEMENT_OUTCOME = Object.freeze({
  SETTLED: 'SETTLED',
  ALREADY_PAID: 'ALREADY_PAID',
  UNKNOWN_ORDER: 'UNKNOWN_ORDER',
  AMOUNT_MISMATCH: 'AMOUNT_MISMATCH',
  MARKED_FAILED: 'MARKED_FAILED',
  DUPLICATE_EVENT: 'DUPLICATE_EVENT',
  IGNORED: 'IGNORED',
});

// Razorpay events that mean money was captured for an order.
export const WEBHOOK_SETTLE_EVENTS = new Set(['payment.captured', 'order.paid']);
export const WEBHOOK_FAILED_EVENT = 'payment.failed';
