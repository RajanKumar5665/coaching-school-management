import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';

// The URL is write-only: validated here for shape only; the destination policy runs in the service.
export const verifyConnectionSchema = Joi.object({
  connectionString: Joi.string()
    .max(1000)
    .pattern(/^postgres(ql)?:\/\//)
    .required(),
  purpose: Joi.string().valid('ATTACH', 'ROTATE').default('ATTACH'),
  instituteId: uuidSchema.when('purpose', { is: 'ROTATE', then: Joi.required(), otherwise: Joi.forbidden() }),
});

export const rotateSchema = Joi.object({
  verificationToken: Joi.string().hex().length(64).required(),
});
