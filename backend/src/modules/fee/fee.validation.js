import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

const isoDate = isoDateOnlySchema;
const paise = Joi.number().integer().min(1).max(100_000_000);
const version = Joi.number().integer().min(1).required();

export const createStructureSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  categoryId: uuidSchema,
  academicSessionId: uuidSchema,
  standardId: uuidSchema,
  courseId: uuidSchema,
  lateFeePaise: Joi.number().integer().min(0).max(10_000_000).default(0),
  installments: Joi.array()
    .items(
      Joi.object({
        label: Joi.string().trim().min(1).max(60).required(),
        dueDate: isoDate.required(),
        amountPaise: paise.required(),
      }),
    )
    .min(1)
    .max(24)
    .required(),
}).oxor('standardId', 'courseId');

export const updateStructureSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120),
  isActive: Joi.boolean(),
  lateFeePaise: Joi.number().integer().min(0).max(10_000_000),
  version,
}).min(2);

export const listStructuresQuerySchema = paginationQuerySchema(['createdAt']).keys({ isActive: Joi.boolean() });

export const generateInvoicesSchema = Joi.object({
  studentIds: Joi.array().items(uuidSchema).unique().min(1).max(500),
});

export const createDiscountSchema = Joi.object({
  studentId: uuidSchema.required(),
  feeStructureId: uuidSchema,
  recurringFeeId: uuidSchema,
  discountType: Joi.string().valid('FIXED', 'PERCENT').required(),
  amountPaise: paise.when('discountType', { is: 'FIXED', then: Joi.required(), otherwise: Joi.forbidden() }),
  percentBps: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .when('discountType', { is: 'PERCENT', then: Joi.required(), otherwise: Joi.forbidden() }),
  reason: Joi.string().trim().min(3).max(300).required(),
}).oxor('feeStructureId', 'recurringFeeId');

export const discountQuerySchema = Joi.object({ studentId: uuidSchema.required() });

export const createInvoiceSchema = Joi.object({
  studentId: uuidSchema.required(),
  description: Joi.string().trim().min(2).max(200).required(),
  dueDate: isoDate.required(),
  grossPaise: paise.required(),
  categoryId: uuidSchema,
});

export const listInvoicesQuerySchema = paginationQuerySchema(['createdAt']).keys({
  studentId: uuidSchema,
  status: Joi.string().valid('UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED'),
  dueFrom: isoDate,
  dueTo: isoDate,
  categoryId: uuidSchema,
  recurringFeeId: uuidSchema,
});

export const cancelInvoiceSchema = Joi.object({ reason: Joi.string().trim().min(3).max(300).required(), version });

export const recordPaymentSchema = Joi.object({
  amountPaise: paise.required(),
  method: Joi.string().valid('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD').required(),
  reference: Joi.string().trim().max(120),
  paidAt: Joi.date().iso().max('now'),
});

export const refundSchema = Joi.object({
  amountPaise: paise.required(),
  reason: Joi.string().trim().min(3).max(300).required(),
});

export const listPaymentsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  studentId: uuidSchema,
  from: isoDate,
  to: isoDate,
});

export const summaryQuerySchema = Joi.object({ from: isoDate.required(), to: isoDate.required() });

export const idParam = (name) => Joi.object({ [name]: uuidSchema.required() });

// Online (Razorpay) fee payments
export const createOnlineOrderSchema = Joi.object({ amountPaise: paise });

const providerId = (prefix) =>
  Joi.string()
    .trim()
    .pattern(new RegExp(`^${prefix}_[A-Za-z0-9]{6,60}$`))
    .required();

export const verifyOnlineOrderSchema = Joi.object({
  razorpayOrderId: providerId('order'),
  razorpayPaymentId: providerId('pay'),
  razorpaySignature: Joi.string().trim().hex().length(64).required(),
});

// Categories, recurring fees, ledger and dues (Phase 6)
const month = Joi.string()
  .pattern(/^\d{4}-(0[1-9]|1[0-2])$/)
  .messages({ 'string.pattern.base': '{#label} must be YYYY-MM.' });

export const createCategorySchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required(),
  description: Joi.string().trim().max(300).allow(''),
});

export const updateCategorySchema = Joi.object({
  name: Joi.string().trim().min(2).max(80),
  description: Joi.string().trim().max(300).allow('', null),
  isActive: Joi.boolean(),
  version,
}).min(2);

export const createRecurringSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  categoryId: uuidSchema,
  standardId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
  amountPaise: paise.required(),
  frequency: Joi.string().valid('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY').required(),
  dueDay: Joi.number().integer().min(1).max(28).required(),
  startMonth: month.required(),
  endMonth: month.custom((value, helpers) => {
    const start = helpers.state.ancestors[0].startMonth;
    return start && value < start ? helpers.message('endMonth must not be before startMonth.') : value;
  }),
  lateFeePaise: Joi.number().integer().min(0).max(10_000_000).default(0),
}).oxor('standardId', 'courseId', 'batchId');

export const updateRecurringSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120),
  categoryId: uuidSchema.allow(null),
  amountPaise: paise,
  dueDay: Joi.number().integer().min(1).max(28),
  endMonth: month.allow(null),
  lateFeePaise: Joi.number().integer().min(0).max(10_000_000),
  isActive: Joi.boolean(),
  version,
}).min(2);

export const listRecurringQuerySchema = paginationQuerySchema(['createdAt']).keys({ isActive: Joi.boolean() });

export const generateRecurringSchema = Joi.object({
  month: month.required(),
  recurringFeeId: uuidSchema,
});

export const listDuesQuerySchema = paginationQuerySchema(['createdAt']).keys({
  search: Joi.string().trim().min(1).max(100),
  standardId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
  overdueOnly: Joi.boolean().default(false),
});
