import Joi from 'joi';

import { INSTITUTE_STATUS, INSTITUTE_TYPES } from '../../shared/constants/app.constants.js';
import {
  emailSchema,
  mobileInSchema,
  paginationQuerySchema,
  uuidSchema,
} from '../../shared/validators/common.validator.js';
import { moduleCodeSchema } from '../entitlement/entitlement.validation.js';
import { WEBSITE_TEMPLATES } from './institute.constants.js';

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;
// First path segments the web app uses itself: an institute cannot take them as its web address.
export const RESERVED_WEB_ADDRESSES = Object.freeze([
  'operator',
  'student',
  'exam',
  'results',
  'activate',
  'api',
  'assets',
  'www',
  'app',
  'admin',
]);
const DOMAIN_REGEX = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export const createInstituteSchema = Joi.object({
  name: Joi.string().trim().min(2).max(200).required(),
  type: Joi.string()
    .valid(...Object.values(INSTITUTE_TYPES))
    .required(),
  ownerName: Joi.string().trim().min(2).max(150).required(),
  ownerMobile: mobileInSchema.required(),
  ownerEmail: emailSchema.required(),
  address: Joi.string().trim().min(5).max(500).required(),
  logoUrl: Joi.string()
    .trim()
    .uri({ scheme: ['https'] })
    .max(500)
    .optional()
    .allow('', null),
  description: Joi.string().trim().max(2000).optional().allow('', null),
  subscriptionPlanId: uuidSchema.required(),
  isTrial: Joi.boolean().default(false),
  websiteTemplate: Joi.string()
    .trim()
    .valid(...WEBSITE_TEMPLATES)
    .default('classic-school'),
  subdomain: Joi.string()
    .trim()
    .lowercase()
    .pattern(SLUG_REGEX)
    .invalid(...RESERVED_WEB_ADDRESSES)
    .required()
    .messages({ 'any.invalid': 'This web address is reserved. Choose another.' }),
  customDomain: Joi.string().trim().lowercase().min(4).max(253).pattern(DOMAIN_REGEX).optional().allow('', null),
  databaseMode: Joi.string().valid('SHARED', 'DEDICATED').default('SHARED'),
  // DEDICATED requires a fresh single-use reference from POST /operator/database-connections/verify;
  // the connection URL itself is never part of this request.
  verificationToken: Joi.string()
    .hex()
    .length(64)
    .when('databaseMode', { is: 'DEDICATED', then: Joi.required(), otherwise: Joi.forbidden() }),
  // Modules to enable; omitted = catalogue defaults. COMING_SOON modules are rejected by the service.
  modules: Joi.array().items(moduleCodeSchema).unique().max(40).optional(),
  // Lets the console retry a create safely; the same key returns the same institute.
  idempotencyKey: Joi.string().guid({ version: 'uuidv4' }).optional(),
});

export const listInstitutesQuerySchema = paginationQuerySchema(['createdAt', 'name', 'status', 'type']).keys({
  status: Joi.string()
    .valid(...Object.values(INSTITUTE_STATUS))
    .optional(),
  type: Joi.string()
    .valid(...Object.values(INSTITUTE_TYPES))
    .optional(),
  search: Joi.string().trim().max(100).optional().allow(''),
});

export const updateInstituteSchema = Joi.object({
  name: Joi.string().trim().min(2).max(200).optional(),
  type: Joi.string()
    .valid(...Object.values(INSTITUTE_TYPES))
    .optional(),
  email: emailSchema.optional(),
  phone: mobileInSchema.optional(),
  address: Joi.string().trim().min(5).max(500).optional(),
  description: Joi.string().trim().max(2000).optional().allow('', null),
  logoUrl: Joi.string()
    .trim()
    .uri({ scheme: ['https'] })
    .max(500)
    .optional()
    .allow('', null),
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});

export const setInstituteStatusSchema = Joi.object({
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});
