import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';

const clock = Joi.string()
  .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
  .messages({ 'string.pattern.base': '{{#label}} must be a time like 09:30' });
const day = Joi.number().integer().min(1).max(7);
const room = Joi.string().trim().min(1).max(40);

const endsAfterStart = (value, helpers) =>
  value.startsAt && value.endsAt && value.endsAt <= value.startsAt
    ? helpers.message('The period must end after it starts.')
    : value;

export const groupQuerySchema = Joi.object({ sectionId: uuidSchema, batchId: uuidSchema }).xor('sectionId', 'batchId');

export const createPeriodSchema = Joi.object({
  sectionId: uuidSchema,
  batchId: uuidSchema,
  dayOfWeek: day.required(),
  startsAt: clock.required(),
  endsAt: clock.required(),
  subjectId: uuidSchema.required(),
  teacherId: uuidSchema,
  room,
})
  .xor('sectionId', 'batchId')
  .custom(endsAfterStart);

export const updatePeriodSchema = Joi.object({
  version: Joi.number().integer().min(1).required(),
  dayOfWeek: day,
  startsAt: clock,
  endsAt: clock,
  subjectId: uuidSchema,
  teacherId: uuidSchema.allow(null),
  room: room.allow(null),
})
  .min(2)
  .custom(endsAfterStart);

export const periodParamSchema = Joi.object({ periodId: uuidSchema.required() });
export const versionBodySchema = Joi.object({ version: Joi.number().integer().min(1).required() });
