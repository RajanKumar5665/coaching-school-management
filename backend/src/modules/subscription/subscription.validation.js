import Joi from 'joi';

import { SUBSCRIPTION_STATUS } from '../../shared/constants/app.constants.js';
import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

export const createPlanSchema = Joi.object({
  code: Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-Z0-9_]{2,50}$/)
    .required(),
  name: Joi.string().trim().min(2).max(100).required(),
  monthlyPricePaise: Joi.number().integer().min(0).max(100_000_000).required(),
  studentLimit: Joi.number().integer().min(1).max(1_000_000).required(),
  teacherLimit: Joi.number().integer().min(1).max(100_000).required(),
  storageLimitMb: Joi.number().integer().min(100).max(10_000_000).required(),
  notificationCredits: Joi.number().integer().min(0).max(10_000_000).default(1000),
  customDomainAllowed: Joi.boolean().default(false),
  features: Joi.object().max(30).default({}),
  isActive: Joi.boolean().default(true),
});

export const updatePlanSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).optional(),
  monthlyPricePaise: Joi.number().integer().min(0).max(100_000_000).optional(),
  studentLimit: Joi.number().integer().min(1).max(1_000_000).optional(),
  teacherLimit: Joi.number().integer().min(1).max(100_000).optional(),
  storageLimitMb: Joi.number().integer().min(100).max(10_000_000).optional(),
  notificationCredits: Joi.number().integer().min(0).max(10_000_000).optional(),
  customDomainAllowed: Joi.boolean().optional(),
  features: Joi.object().max(30).optional(),
  isActive: Joi.boolean().optional(),
}).min(1);

export const listSubscriptionsQuerySchema = paginationQuerySchema(['createdAt', 'endsAt', 'status']).keys({
  status: Joi.string()
    .valid(...Object.values(SUBSCRIPTION_STATUS))
    .optional(),
  instituteId: uuidSchema.optional(),
});

export const changePlanSchema = Joi.object({
  planId: uuidSchema.required(),
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});

export const renewSubscriptionSchema = Joi.object({
  durationDays: Joi.number().integer().min(1).max(1095).default(30),
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});

export const recordPaymentSchema = Joi.object({
  subscriptionId: uuidSchema.required(),
  amountPaise: Joi.number().integer().min(1).max(100_000_000).required(),
  provider: Joi.string().valid('RAZORPAY', 'MANUAL').default('MANUAL'),
  providerOrderId: Joi.string().trim().max(128).optional(),
  providerPaymentId: Joi.string().trim().max(128).optional(),
  metadata: Joi.object().max(20).default({}),
});
