import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';

const billingMonthsSchema = Joi.number().integer().valid(1, 3, 6, 12).default(1);

export const createOrderSchema = Joi.object({
  planId: uuidSchema.optional(),
  billingMonths: billingMonthsSchema,
});

export const orderParamSchema = Joi.object({ orderId: uuidSchema.required() });

export const verifyCheckoutSchema = Joi.object({
  razorpayOrderId: Joi.string()
    .trim()
    .pattern(/^order_[A-Za-z0-9]{6,40}$/)
    .required(),
  razorpayPaymentId: Joi.string()
    .trim()
    .pattern(/^pay_[A-Za-z0-9]{6,40}$/)
    .required(),
  razorpaySignature: Joi.string().trim().hex().length(64).required(),
});

export const webhookHeadersSchema = Joi.object({
  'x-razorpay-signature': Joi.string().trim().hex().length(64).required(),
  'x-razorpay-event-id': Joi.string()
    .trim()
    .max(128)
    .pattern(/^[A-Za-z0-9_-]+$/)
    .optional(),
}).unknown(true);
