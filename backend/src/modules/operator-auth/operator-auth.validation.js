import Joi from 'joi';

import { emailSchema } from '../../shared/validators/common.validator.js';

// Passwords and opaque tokens are never trimmed (AI_RULES §3).
const password = Joi.string().min(8).max(128);
const totpCode = Joi.string().pattern(/^\d{6}$/);

export const operatorLoginSchema = Joi.object({
  email: emailSchema.required(),
  password: password.required(),
});

export const operatorRefreshSchema = Joi.object({
  refreshToken: Joi.string().hex().length(64).required(),
});

export const mfaVerifySchema = Joi.object({
  challengeToken: Joi.string().hex().length(64).required(),
  code: totpCode.required(),
});

export const mfaConfirmSchema = Joi.object({ code: totpCode.required() });

export const reauthSchema = Joi.object({ password: password.required(), code: totpCode.required() });
