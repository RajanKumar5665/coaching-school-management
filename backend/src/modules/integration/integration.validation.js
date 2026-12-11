import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';
import { INTEGRATION_CHANNELS } from './integration.constants.js';

// Field names are checked against the provider in the service (they depend on the chosen provider).
const values = (max) =>
  Joi.object()
    .pattern(/^[a-zA-Z][a-zA-Z0-9]{1,39}$/, Joi.string().trim().min(1).max(max))
    .max(10);

export const integrationParamSchema = Joi.object({
  id: uuidSchema.required(),
  channel: Joi.string()
    .valid(...INTEGRATION_CHANNELS)
    .required(),
});

export const saveIntegrationSchema = Joi.object({
  provider: Joi.string()
    .pattern(/^[A-Z][A-Z0-9_]{1,39}$/)
    .required(),
  status: Joi.string().valid('ACTIVE', 'DISABLED').default('ACTIVE'),
  settings: values(254).default({}),
  // Omitted secrets keep their stored value (same provider only).
  secrets: values(2000).default({}),
  // Required when the channel is already configured (optimistic locking).
  version: Joi.number().integer().min(1),
});
