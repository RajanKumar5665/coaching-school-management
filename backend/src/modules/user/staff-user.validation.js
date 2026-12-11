import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';
import { STAFF_ROLE_CODES } from './staff-user.service.js';

const branchIds = Joi.array().items(uuidSchema).unique().max(50);

export const createStaffUserSchema = Joi.object({
  fullName: Joi.string().trim().min(2).max(150).required(),
  email: Joi.string().trim().lowercase().email().max(254),
  phone: Joi.string()
    .trim()
    .pattern(/^[6-9]\d{9}$/),
  roleCode: Joi.string()
    .valid(...STAFF_ROLE_CODES)
    .required(),
  allBranches: Joi.boolean().default(false),
  // At least one branch unless the user works across every branch.
  branchIds: branchIds.when('allBranches', {
    is: true,
    then: branchIds.default([]),
    otherwise: branchIds.min(1).required(),
  }),
}).or('email', 'phone');

export const setStaffAccessSchema = Joi.object({
  branchIds: branchIds.required(),
  allBranches: Joi.boolean(),
});

export const setStaffStatusSchema = Joi.object({
  status: Joi.string().valid('ACTIVE', 'INACTIVE').required(),
});

export const memberParamSchema = Joi.object({ memberId: uuidSchema.required() });
