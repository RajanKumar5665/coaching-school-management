import Joi from 'joi';

import { INSTITUTE_TYPES } from '../../shared/constants/app.constants.js';
import { uuidSchema } from '../../shared/validators/common.validator.js';

const phone = Joi.string()
  .trim()
  .pattern(/^[0-9+][0-9 -]{6,19}$/);
const optionalFields = {
  address: Joi.string().trim().max(500).allow(null),
  phone: phone.allow(null),
  email: Joi.string().trim().lowercase().email().max(254).allow(null),
};

export const createBranchSchema = Joi.object({
  code: Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-Z0-9][A-Z0-9-]{1,19}$/)
    .required(),
  name: Joi.string().trim().min(2).max(120).required(),
  branchType: Joi.string()
    .valid(...Object.values(INSTITUTE_TYPES))
    .required(),
  ...optionalFields,
});

export const updateBranchSchema = Joi.object({
  version: Joi.number().integer().min(1).required(),
  name: Joi.string().trim().min(2).max(120),
  status: Joi.string().valid('ACTIVE', 'INACTIVE'),
  ...optionalFields,
});

export const branchParamSchema = Joi.object({ branchId: uuidSchema.required() });
export const operatorBranchParamSchema = Joi.object({ id: uuidSchema.required(), branchId: uuidSchema.required() });
