import {
  createBillingOrder,
  getUsageForInstitute,
  handleRazorpayWebhook,
  listBillingOrders,
  verifyCheckoutPayment,
} from '../../../modules/billing/billing.service.js';
import { sendPaginated, sendSuccess } from '../../../shared/http/response.js';

const requestMeta = (req) => ({ ipAddress: req.ip, userAgent: req.get('user-agent') || null });

const operatorScope = (req) => ({ kind: 'operator', actorId: req.auth.actorId, ...requestMeta(req) });

const instituteScope = (req) => ({
  kind: 'institute',
  instituteId: req.instituteContext.instituteId,
  userId: req.auth.actorId,
  ...requestMeta(req),
});

// Operator console
export const operatorCreateOrder = async (req, res) => {
  const data = await createBillingOrder(req.params.instituteId, req.body, operatorScope(req));
  return sendSuccess(res, { statusCode: 201, message: 'Billing order created.', data });
};

export const operatorListOrders = async (req, res) => {
  const result = await listBillingOrders(req.params.instituteId, req.query, operatorScope(req));
  return sendPaginated(res, { message: 'Billing orders retrieved.', ...result });
};

export const operatorGetUsage = async (req, res) => {
  const data = await getUsageForInstitute(req.params.instituteId, operatorScope(req));
  return sendSuccess(res, { message: 'Plan usage retrieved.', data });
};

// Institute portal
export const instituteCreateOrder = async (req, res) => {
  const data = await createBillingOrder(req.instituteContext.instituteId, req.body, instituteScope(req));
  return sendSuccess(res, { statusCode: 201, message: 'Billing order created.', data });
};

export const instituteVerifyPayment = async (req, res) => {
  const scope = instituteScope(req);
  const data = await verifyCheckoutPayment(scope.instituteId, req.params.orderId, req.body, scope);
  return sendSuccess(res, { message: 'Payment verified.', data });
};

export const instituteListOrders = async (req, res) => {
  const result = await listBillingOrders(req.instituteContext.instituteId, req.query, instituteScope(req));
  return sendPaginated(res, { message: 'Billing orders retrieved.', ...result });
};

export const instituteGetUsage = async (req, res) => {
  const data = await getUsageForInstitute(req.instituteContext.instituteId, instituteScope(req));
  return sendSuccess(res, { message: 'Plan usage retrieved.', data });
};

// Provider webhook (raw body, signature-verified in the service)
export const razorpayWebhook = async (req, res) => {
  const data = await handleRazorpayWebhook({
    rawBody: req.body,
    signature: req.validated.headers['x-razorpay-signature'],
    eventId: req.validated.headers['x-razorpay-event-id'] || null,
  });
  return sendSuccess(res, { message: 'Webhook processed.', data });
};
