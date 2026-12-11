import Joi from 'joi';

import { PORTAL_AUDIENCES } from '../../shared/constants/app.constants.js';
import { emailSchema, mobileInSchema, uuidSchema } from '../../shared/validators/common.validator.js';

export const passwordLoginSchema = Joi.object({
  email: emailSchema.required(),
  password: Joi.string().min(8).max(128).required(),
  portal: Joi.string()
    .valid(PORTAL_AUDIENCES.INSTITUTE, PORTAL_AUDIENCES.STUDENT, PORTAL_AUDIENCES.PARENT)
    .default(PORTAL_AUDIENCES.INSTITUTE),
  deviceId: Joi.string().trim().max(150).optional(),
  deviceName: Joi.string().trim().max(150).optional(),
});

export const otpRequestSchema = Joi.object({
  phone: mobileInSchema.required(),
  purpose: Joi.string().valid('LOGIN', 'REGISTER', 'ACCOUNT_RECOVERY').default('LOGIN'),
});

export const otpVerifySchema = Joi.object({
  challengeId: uuidSchema.required(),
  phone: mobileInSchema.required(),
  otp: Joi.string()
    .trim()
    .pattern(/^\d{6}$/)
    .required(),
  fullName: Joi.string().trim().min(2).max(150).optional(),
  portal: Joi.string()
    .valid(PORTAL_AUDIENCES.INSTITUTE, PORTAL_AUDIENCES.STUDENT, PORTAL_AUDIENCES.PARENT)
    .default(PORTAL_AUDIENCES.STUDENT),
  deviceId: Joi.string().trim().max(150).optional(),
  deviceName: Joi.string().trim().max(150).optional(),
});

// The audience is fixed when the session is created; a refresh can never pick a different one.
export const refreshSchema = Joi.object({
  refreshToken: Joi.string().hex().length(64).required(),
});

export const instituteHeaderSchema = Joi.object({
  'x-institute-id': uuidSchema.required(),
}).unknown(true);
