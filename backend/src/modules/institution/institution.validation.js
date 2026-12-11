import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';
import { AFFILIATION_BOARDS, DOCUMENT_TYPES, SIGNATURE_KINDS } from './institution.constants.js';
import { ONBOARDING_CODES } from './onboarding.constants.js';

const text = (max) => Joi.string().trim().max(max).allow(null, '').empty('').default(null);
const DOCUMENT_CODES = Object.keys(DOCUMENT_TYPES);

// Type-specific rules (school vs coaching fields, affiliation details) are checked in the service.
export const saveProfileSchema = Joi.object({
  version: Joi.number().integer().min(1),
  website: Joi.string()
    .trim()
    .max(254)
    .uri({ scheme: ['http', 'https'] })
    .allow(null, '')
    .empty('')
    .default(null),
  contactEmail: Joi.string().trim().lowercase().email().max(254).allow(null, '').empty('').default(null),
  contactPhone: Joi.string()
    .trim()
    .pattern(/^[0-9+][0-9 -]{6,19}$/)
    .allow(null, '')
    .empty('')
    .default(null),
  address: text(500),
  city: text(80),
  state: text(80),
  pincode: Joi.string()
    .trim()
    .pattern(/^[1-9][0-9]{5}$/)
    .allow(null, '')
    .empty('')
    .default(null),
  establishedYear: Joi.number().integer().min(1800).max(2100).allow(null).default(null),
  affiliationBoard: Joi.string()
    .valid(...AFFILIATION_BOARDS)
    .allow(null)
    .default(null),
  boardName: text(120),
  affiliationNumber: text(40),
  recognitionNumber: text(40),
  udiseCode: Joi.string()
    .trim()
    .pattern(/^[0-9]{11}$/)
    .allow(null, '')
    .empty('')
    .default(null)
    .messages({ 'string.pattern.base': 'UDISE code must be 11 digits.' }),
  principalName: text(120),
  managementName: text(160),
  directorName: text(120),
  authorizedSignatoryName: text(120),
  authorizedSignatoryDesignation: text(80),
});

export const signatureUploadSchema = Joi.object({
  kind: Joi.string()
    .valid(...SIGNATURE_KINDS)
    .required(),
  label: Joi.string().trim().min(2).max(80).required(),
  signerName: text(120),
  designation: text(80),
  // Multipart fields arrive as text: a comma-separated list of document types.
  allowedDocuments: Joi.string()
    .trim()
    .max(400)
    .pattern(/^[A-Z_,]*$/)
    .allow('')
    .default(''),
});

export const signatureParamSchema = Joi.object({ signatureId: uuidSchema.required() });

export const updateSignatureSchema = Joi.object({
  version: Joi.number().integer().min(1).required(),
  label: Joi.string().trim().min(2).max(80),
  signerName: text(120),
  designation: text(80),
  allowedDocuments: Joi.array()
    .items(Joi.string().valid(...DOCUMENT_CODES))
    .unique()
    .max(DOCUMENT_CODES.length),
  status: Joi.string().valid('ACTIVE', 'ARCHIVED'),
}).min(2);

export const documentParamSchema = Joi.object({
  documentType: Joi.string()
    .valid(...DOCUMENT_CODES)
    .required(),
});

export const saveDocumentSettingsSchema = Joi.object({
  version: Joi.number().integer().min(1),
  numberPrefix: Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-Z0-9/-]{0,12}$/)
    .allow('')
    .default(''),
  numberPadding: Joi.number().integer().min(1).max(8).default(4),
  includeYear: Joi.boolean().default(true),
  resetYearly: Joi.boolean().default(true),
  templateKey: Joi.string()
    .pattern(/^[a-z0-9-]{2,40}$/)
    .required(),
  showLogo: Joi.boolean().default(true),
  footerText: text(300),
  signatureId: uuidSchema.allow(null).default(null),
  stampId: uuidSchema.allow(null).default(null),
  signaturePosition: Joi.string().valid('LEFT', 'CENTER', 'RIGHT').default('RIGHT'),
});

export const setRequirementsSchema = Joi.object({
  requirements: Joi.array()
    .items(
      Joi.object({
        itemCode: Joi.string()
          .valid(...ONBOARDING_CODES)
          .required(),
        isRequired: Joi.boolean().required(),
      }),
    )
    .min(1)
    .max(ONBOARDING_CODES.length)
    .unique('itemCode')
    .required(),
});
