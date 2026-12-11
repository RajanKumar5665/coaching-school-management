import { Router } from 'express';

import {
  requireInstituteAuth,
  requirePermission,
  requireStaffMember,
  resolveInstituteContext,
} from '../../../modules/auth/auth.middleware.js';
import {
  createOrderSchema,
  orderParamSchema,
  verifyCheckoutSchema,
  webhookHeadersSchema,
} from '../../../modules/billing/billing.validation.js';
import { PERMISSIONS } from '../../../shared/constants/app.constants.js';
import { validate } from '../../../shared/middlewares/validate.middleware.js';
import { paginationQuerySchema } from '../../../shared/validators/common.validator.js';
import * as billingController from '../controllers/billing.controller.js';

// Institute portal: /api/v1/institute/billing
export const instituteBillingRouter = Router();

instituteBillingRouter.use(
  requireInstituteAuth,
  resolveInstituteContext,
  requireStaffMember,
  requirePermission(PERMISSIONS.INSTITUTE_MANAGE_BILLING),
);
instituteBillingRouter.get('/usage', billingController.instituteGetUsage);
instituteBillingRouter.get(
  '/orders',
  validate({ query: paginationQuerySchema(['createdAt']) }),
  billingController.instituteListOrders,
);
instituteBillingRouter.post('/orders', validate({ body: createOrderSchema }), billingController.instituteCreateOrder);
instituteBillingRouter.post(
  '/orders/:orderId/verify',
  validate({ params: orderParamSchema, body: verifyCheckoutSchema }),
  billingController.instituteVerifyPayment,
);

// Provider webhooks: /api/v1/webhooks (no login; raw body + HMAC signature)
export const webhookRouter = Router();

webhookRouter.post('/razorpay', validate({ headers: webhookHeadersSchema }), billingController.razorpayWebhook);
