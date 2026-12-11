import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { GENDERS, PARENT_RELATIONS, STUDENT_STATUS } from './student.constants.js';

const isoDate = isoDateOnlySchema;
const mobile = Joi.string()
  .trim()
  .pattern(/^[6-9]\d{9}$/);

export const placementShape = {
  academicSessionId: uuidSchema,
  standardId: uuidSchema,
  sectionId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
  rollNumber: Joi.string().trim().max(20),
};

const parentSchema = Joi.object({
  fullName: Joi.string().trim().min(1).max(150).required(),
  phone: mobile,
  email: Joi.string().trim().lowercase().email().max(254),
  relation: Joi.string()
    .valid(...PARENT_RELATIONS)
    .required(),
  isPrimary: Joi.boolean().default(false),
}).or('phone', 'email');

const profileShape = {
  fullName: Joi.string().trim().min(1).max(150),
  gender: Joi.string().valid(...GENDERS),
  dateOfBirth: isoDate,
  email: Joi.string().trim().lowercase().email().max(254),
  phone: mobile,
  address: Joi.string().trim().max(500),
  admissionDate: isoDate,
};

// A student is placed in a school section (standard + section) or a coaching batch (course + batch), or neither yet.
const placementRules = (schema) => schema.with('sectionId', 'standardId').with('batchId', 'courseId');

export const createStudentSchema = placementRules(
  Joi.object({
    ...profileShape,
    fullName: profileShape.fullName.required(),
    ...placementShape,
    parents: Joi.array().items(parentSchema).max(4).default([]),
  }),
);

export const updateStudentSchema = placementRules(
  Joi.object({
    ...profileShape,
    ...Object.fromEntries(Object.entries(placementShape).map(([k, v]) => [k, v.allow(null)])),
    address: profileShape.address.allow(null),
    version: Joi.number().integer().min(1).required(),
  }).min(2),
);

export const changeStatusSchema = Joi.object({
  status: Joi.string()
    .valid(...Object.values(STUDENT_STATUS))
    .required(),
  reason: Joi.string()
    .trim()
    .min(3)
    .max(500)
    .when('status', { is: 'ACTIVE', then: Joi.optional(), otherwise: Joi.required() }),
  version: Joi.number().integer().min(1).required(),
});

export const listStudentsQuerySchema = paginationQuerySchema([
  'createdAt',
  'fullName',
  'studentCode',
  'admissionDate',
  'rollNumber',
]).keys({
  search: Joi.string().trim().max(100),
  status: Joi.string().valid(...Object.values(STUDENT_STATUS)),
  academicSessionId: uuidSchema,
  standardId: uuidSchema,
  sectionId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
});

export const studentParamSchema = Joi.object({ studentId: uuidSchema.required() });

// Student photos and documents (multipart fields arrive as strings; the file itself is checked by sniffing).
export const STUDENT_DOCUMENT_TYPES = Object.freeze([
  'PHOTO',
  'BIRTH_CERTIFICATE',
  'TRANSFER_CERTIFICATE',
  'ID_PROOF',
  'MARKSHEET',
  'OTHER',
]);

export const uploadDocumentSchema = Joi.object({
  documentType: Joi.string()
    .trim()
    .uppercase()
    .valid(...STUDENT_DOCUMENT_TYPES)
    .required(),
  title: Joi.string().trim().min(1).max(120),
});

export const documentParamSchema = Joi.object({
  studentId: uuidSchema.required(),
  documentId: uuidSchema.required(),
});

export const archiveDocumentSchema = Joi.object({ version: Joi.number().integer().min(1).required() });

export const importParamSchema = Joi.object({ jobId: uuidSchema.required() });
export const importTemplateQuerySchema = Joi.object({
  variant: Joi.string().trim().lowercase().valid('school', 'coaching').default('school'),
});

export const idCardGroupQuerySchema = Joi.object({ sectionId: uuidSchema, batchId: uuidSchema }).xor(
  'sectionId',
  'batchId',
);

// Extra batch enrollments (coaching)
export const enrollmentParamSchema = studentParamSchema.keys({ enrollmentId: uuidSchema.required() });
export const enrollBatchSchema = Joi.object({ batchId: uuidSchema.required(), enrolledOn: isoDateOnlySchema });
export const endEnrollmentSchema = Joi.object({
  endedOn: isoDateOnlySchema,
  version: Joi.number().integer().min(1).required(),
});
