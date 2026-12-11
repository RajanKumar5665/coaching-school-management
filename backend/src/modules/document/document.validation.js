import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { CERTIFICATE_TYPES, DOCUMENT_STATUSES } from './document.constants.js';

const version = Joi.number().integer().min(1);
const remarks = Joi.string().trim().max(300).allow('', null);
const conduct = Joi.string().trim().min(2).max(60);

/** What each certificate asks for. Everything else printed comes from the student's record at issue. */
export const DETAIL_SCHEMAS = Object.freeze({
  TRANSFER_CERTIFICATE: Joi.object({
    dateOfLeaving: isoDateOnlySchema.required(),
    reasonForLeaving: Joi.string().trim().min(3).max(200).required(),
    lastClassStudied: Joi.string().trim().max(100).allow('', null),
    lastExamResult: Joi.string().trim().max(150).allow('', null),
    promotionStatus: Joi.string().valid('QUALIFIED', 'NOT_QUALIFIED', 'NOT_APPLICABLE').required(),
    conduct: conduct.default('Good'),
    nationality: Joi.string().trim().min(2).max(40).default('Indian'),
    workingDays: Joi.number().integer().min(0).max(400).allow(null),
    daysPresent: Joi.number().integer().min(0).max(Joi.ref('workingDays')).allow(null),
    duesNote: Joi.string().trim().max(200).allow('', null),
    remarks,
  }),
  BONAFIDE_CERTIFICATE: Joi.object({
    purpose: Joi.string().trim().min(3).max(150).required(),
    remarks,
  }),
  CHARACTER_CERTIFICATE: Joi.object({
    conduct: conduct.default('Good'),
    studiedUpTo: isoDateOnlySchema.allow(null),
    remarks,
  }),
  COURSE_COMPLETION_CERTIFICATE: Joi.object({
    courseName: Joi.string().trim().min(2).max(120).allow('', null),
    completedOn: isoDateOnlySchema.required(),
    performance: Joi.string().trim().max(100).allow('', null),
    remarks,
  }),
});

/** Request body shape only; the details are checked against their type in the service. */
export const createDocumentSchema = Joi.object({
  documentType: Joi.string()
    .valid(...CERTIFICATE_TYPES)
    .required(),
  studentId: uuidSchema.required(),
  details: Joi.object().unknown(true).default({}),
  submit: Joi.boolean().default(false),
});

export const updateDocumentSchema = Joi.object({
  version: version.required(),
  details: Joi.object().unknown(true).required(),
});

export const versionSchema = Joi.object({ version: version.required() });
export const approveSchema = Joi.object({
  version: version.required(),
  note: Joi.string().trim().max(500).allow('', null),
});
export const rejectSchema = Joi.object({
  version: version.required(),
  note: Joi.string().trim().min(3).max(500).required(),
});
export const cancelSchema = Joi.object({
  version: version.required(),
  reason: Joi.string().trim().min(3).max(500).required(),
});

export const documentParamSchema = Joi.object({ documentId: uuidSchema.required() });

export const listDocumentsQuerySchema = paginationQuerySchema(['createdAt', 'issuedAt', 'studentName']).keys({
  status: Joi.string().valid(...DOCUMENT_STATUSES),
  documentType: Joi.string().valid(...CERTIFICATE_TYPES),
  studentId: uuidSchema,
  search: Joi.string().trim().max(80).allow(''),
});

export const marksheetParamSchema = Joi.object({ examId: uuidSchema.required() });
export const marksheetQuerySchema = Joi.object({ studentId: uuidSchema });
