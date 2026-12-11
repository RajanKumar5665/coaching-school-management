import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

const isoDate = isoDateOnlySchema;
const status = Joi.string().valid('PRESENT', 'ABSENT', 'LATE');
const group = { sectionId: uuidSchema, batchId: uuidSchema };
// Subject-wise mode only (the service checks the institute's mode).
const subjectId = uuidSchema;

export const markAttendanceSchema = Joi.object({
  date: isoDate.required(),
  ...group,
  subjectId,
  entries: Joi.array()
    .items(
      Joi.object({
        studentId: uuidSchema.required(),
        status: status.required(),
        remarks: Joi.string().trim().max(300),
      }),
    )
    .min(1)
    .max(300)
    .unique('studentId')
    .required(),
}).xor('sectionId', 'batchId');

export const rosterQuerySchema = Joi.object({ date: isoDate.required(), ...group, subjectId }).xor(
  'sectionId',
  'batchId',
);

export const groupQuerySchema = Joi.object(group).xor('sectionId', 'batchId');

export const attendanceSettingsSchema = Joi.object({
  mode: Joi.string().valid('DAILY', 'SUBJECT').required(),
  version: Joi.number().integer().min(1).required(),
});

export const reportQuerySchema = Joi.object({
  month: Joi.string()
    .pattern(/^\d{4}-(0[1-9]|1[0-2])$/)
    .required(),
  ...group,
  subjectId,
}).xor('sectionId', 'batchId');

export const historyQuerySchema = Joi.object({ from: isoDate.required(), to: isoDate.required() }).custom((v, h) =>
  v.to < v.from ? h.message('to must not be before from') : v,
);

export const studentParamSchema = Joi.object({ studentId: uuidSchema.required() });
export const correctionParamSchema = Joi.object({ correctionId: uuidSchema.required() });

export const createCorrectionSchema = Joi.object({
  attendanceId: uuidSchema.required(),
  requestedStatus: status.required(),
  reason: Joi.string().trim().min(3).max(500).required(),
});

export const listCorrectionsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  status: Joi.string().valid('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'),
});

export const decideCorrectionSchema = Joi.object({
  status: Joi.string().valid('APPROVED', 'REJECTED').required(),
  note: Joi.string().trim().max(500),
  version: Joi.number().integer().min(1).required(),
});
