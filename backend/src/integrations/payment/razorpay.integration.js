import crypto from 'node:crypto';

import { env } from '../../config/env.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';

const REQUEST_TIMEOUT_MS = 10_000;

const providerUnavailable = (message = 'Online payments are not configured.') =>
  new AppError(message, { statusCode: 503, code: ERROR_CODES.PAYMENT_PROVIDER_UNAVAILABLE });

const hmacHex = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');

const safeEqualHex = (expectedHex, receivedHex) => {
  if (typeof receivedHex !== 'string' || !/^[0-9a-f]{64}$/i.test(receivedHex)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(receivedHex.toLowerCase(), 'hex'));
};

export const isRazorpayConfigured = () => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

export const getRazorpayPublicKeyId = () => env.RAZORPAY_KEY_ID || null;

/**
 * Creates a Razorpay order. Amounts are integer paise end to end.
 * In the test environment, a deterministic fake order id is returned and the network is never used.
 */
export const createRazorpayOrder = async ({ amountPaise, receipt, notes = {} }) => {
  if (!isRazorpayConfigured()) {
    throw providerUnavailable();
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new AppError('Order amount must be a positive integer number of paise.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }

  if (env.NODE_ENV === 'test') {
    return { providerOrderId: `order_TEST${crypto.randomBytes(7).toString('hex')}`, amountPaise, currency: 'INR' };
  }

  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  let response;
  try {
    response = await fetch(`${env.RAZORPAY_API_BASE_URL}/orders`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, notes }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    logger.error('Razorpay order request failed', { reason: err?.name || 'network_error' });
    throw providerUnavailable('Payment provider could not be reached. Please retry.');
  }

  if (!response.ok) {
    logger.error('Razorpay order request rejected', { status: response.status });
    throw providerUnavailable('Payment provider rejected the order request.');
  }

  const body = await response.json();
  if (body?.amount !== amountPaise || typeof body?.id !== 'string') {
    logger.error('Razorpay order response mismatch', { status: response.status });
    throw providerUnavailable('Payment provider returned an unexpected order.');
  }
  return { providerOrderId: body.id, amountPaise: body.amount, currency: body.currency };
};

/** Checkout callback signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
export const verifyCheckoutSignature = ({ providerOrderId, providerPaymentId, signature }) => {
  if (!isRazorpayConfigured()) {
    throw providerUnavailable();
  }
  const expected = hmacHex(env.RAZORPAY_KEY_SECRET, `${providerOrderId}|${providerPaymentId}`);
  return safeEqualHex(expected, signature);
};

/** Webhook signature: HMAC_SHA256(raw request body, webhook_secret). */
export const verifyWebhookSignature = (rawBody, signature) => {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw providerUnavailable('Payment webhooks are not configured.');
  }
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    return false;
  }
  return safeEqualHex(hmacHex(env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);
};

// Test-only helpers so integration tests can build valid provider signatures.
export const signCheckoutForTest = ({ providerOrderId, providerPaymentId }) =>
  hmacHex(env.RAZORPAY_KEY_SECRET, `${providerOrderId}|${providerPaymentId}`);

export const signWebhookForTest = (rawBody) => hmacHex(env.RAZORPAY_WEBHOOK_SECRET, rawBody);
