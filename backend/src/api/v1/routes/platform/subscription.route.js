import { Router } from 'express';
import Joi from 'joi';

import { createOrderSchema } from '../../../../modules/billing/billing.validation.js';
import { requireOperatorAuth } from '../../../../modules/operator-auth/operator-auth.middleware.js';
import {
  changePlanSchema,
  createPlanSchema,
  listSubscriptionsQuerySchema,
  recordPaymentSchema,
  renewSubscriptionSchema,
  updatePlanSchema,
} from '../../../../modules/subscription/subscription.validation.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { paginationQuerySchema, uuidSchema } from '../../../../shared/validators/common.validator.js';
import * as billingController from '../../controllers/billing.controller.js';
import * as subscriptionController from '../../controllers/platform/subscription.controller.js';

const router = Router();
const planParamSchema = Joi.object({ planId: uuidSchema.required() });
const subParamSchema = Joi.object({ subscriptionId: uuidSchema.required() });
const instParamSchema = Joi.object({ instituteId: uuidSchema.required() });

router.use(requireOperatorAuth);

router.get('/plans', subscriptionController.getPlans);
router.post('/plans', validate({ body: createPlanSchema }), subscriptionController.createPlanHandler);
router.patch(
  '/plans/:planId',
  validate({ params: planParamSchema, body: updatePlanSchema }),
  subscriptionController.updatePlanHandler,
);

router.get('/', validate({ query: listSubscriptionsQuerySchema }), subscriptionController.getSubscriptions);
router.patch(
  '/:subscriptionId/plan',
  validate({ params: subParamSchema, body: changePlanSchema }),
  subscriptionController.changePlan,
);
router.post(
  '/:subscriptionId/renew',
  validate({ params: subParamSchema, body: renewSubscriptionSchema }),
  subscriptionController.renew,
);

router.get(
  '/institutes/:instituteId/payments',
  validate({ params: instParamSchema, query: paginationQuerySchema(['createdAt']) }),
  subscriptionController.getPayments,
);
router.post(
  '/institutes/:instituteId/payments',
  validate({ params: instParamSchema, body: recordPaymentSchema }),
  subscriptionController.recordPayment,
);

router.get('/institutes/:instituteId/usage', validate({ params: instParamSchema }), billingController.operatorGetUsage);
router.get(
  '/institutes/:instituteId/billing-orders',
  validate({ params: instParamSchema, query: paginationQuerySchema(['createdAt']) }),
  billingController.operatorListOrders,
);
router.post(
  '/institutes/:instituteId/billing-orders',
  validate({ params: instParamSchema, body: createOrderSchema }),
  billingController.operatorCreateOrder,
);

router.post('/lifecycle/run', subscriptionController.runLifecycle);

export default router;
