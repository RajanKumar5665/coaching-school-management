import Joi from 'joi';

// Opaque token and password are never trimmed. Password: 10-128 chars with a letter and a digit.
export const acceptInvitationSchema = Joi.object({
  token: Joi.string().hex().length(64).required(),
  password: Joi.string()
    .min(10)
    .max(128)
    .pattern(/[A-Za-z]/, 'letter')
    .pattern(/\d/, 'digit')
    .required(),
});
