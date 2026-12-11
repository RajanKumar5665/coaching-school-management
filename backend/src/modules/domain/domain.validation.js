import Joi from 'joi';

import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { DOMAIN_STATUS, DOMAIN_TYPES, SSL_STATUS } from './domain.constants.js';

const DOMAIN_REGEX = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export const addCustomDomainSchema = Joi.object({
  domain: Joi.string().trim().lowercase().min(4).max(253).pattern(DOMAIN_REGEX).required(),
});

export const listDomainsQuerySchema = paginationQuerySchema(['createdAt', 'domain', 'status']).keys({
  type: Joi.string()
    .valid(...Object.values(DOMAIN_TYPES))
    .optional(),
  status: Joi.string()
    .valid(...Object.values(DOMAIN_STATUS))
    .optional(),
  instituteId: uuidSchema.optional(),
});

export const updateDomainStatusSchema = Joi.object({
  status: Joi.string()
    .valid(...Object.values(DOMAIN_STATUS))
    .optional(),
  sslStatus: Joi.string()
    .valid(...Object.values(SSL_STATUS))
    .optional(),
}).min(1);
