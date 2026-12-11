import Joi from 'joi';

import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

const version = Joi.number().integer().min(1);
const marks = Joi.number().precision(2).min(0).max(1000);

export const HOMEWORK_KINDS = Object.freeze(['HOMEWORK', 'ASSIGNMENT']);

export const listHomeworkQuerySchema = paginationQuerySchema(['dueAt', 'createdAt', 'title']).keys({
  sectionId: uuidSchema,
  batchId: uuidSchema,
  subjectId: uuidSchema,
  status: Joi.string().valid('OPEN', 'CLOSED'),
  due: Joi.string().valid('UPCOMING', 'PAST'),
  mine: Joi.boolean().default(false),
});

export const createHomeworkSchema = Joi.object({
  sectionId: uuidSchema,
  batchId: uuidSchema,
  subjectId: uuidSchema.required(),
  kind: Joi.string()
    .valid(...HOMEWORK_KINDS)
    .default('HOMEWORK'),
  title: Joi.string().trim().min(2).max(160).required(),
  instructions: Joi.string().trim().max(5000).allow(''),
  dueAt: Joi.date().iso().required(),
  maxMarks: marks.greater(0),
  allowLate: Joi.boolean().default(false),
}).xor('sectionId', 'batchId');

export const updateHomeworkSchema = Joi.object({
  version: version.required(),
  kind: Joi.string().valid(...HOMEWORK_KINDS),
  title: Joi.string().trim().min(2).max(160),
  instructions: Joi.string().trim().max(5000).allow('', null),
  dueAt: Joi.date().iso(),
  maxMarks: marks.greater(0).allow(null),
  allowLate: Joi.boolean(),
  status: Joi.string().valid('OPEN', 'CLOSED'),
}).min(2);

export const homeworkParamSchema = Joi.object({ homeworkId: uuidSchema.required() });
export const fileParamSchema = Joi.object({ homeworkId: uuidSchema.required(), fileId: uuidSchema.required() });
export const submissionParamSchema = Joi.object({
  homeworkId: uuidSchema.required(),
  studentId: uuidSchema.required(),
});
export const versionBodySchema = Joi.object({ version: version.required() });

export const recordSubmissionSchema = Joi.object({
  answerText: Joi.string().trim().max(5000).allow('', null),
  version,
});

export const reviewSubmissionSchema = Joi.object({
  outcome: Joi.string().valid('REVIEWED', 'RETURNED').required(),
  marks: marks.allow(null),
  feedback: Joi.string().trim().max(2000).allow('', null),
  version: version.required(),
});
