import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { ACADEMIC_ENTITIES } from './academic.constants.js';

const name = (max) => Joi.string().trim().min(1).max(max);
const code = Joi.string()
  .trim()
  .uppercase()
  .pattern(/^[A-Z0-9_-]{2,20}$/);
const isoDate = isoDateOnlySchema;
const clock = Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/);

const shapes = {
  sessions: {
    create: {
      name: name(60).min(2).required(),
      startsOn: isoDate.required(),
      endsOn: isoDate.required(),
      isCurrent: Joi.boolean().default(false),
    },
    update: { name: name(60).min(2), startsOn: isoDate, endsOn: isoDate, isCurrent: Joi.boolean() },
  },
  standards: {
    create: { name: name(60).required(), displayOrder: Joi.number().integer().min(0).max(1000).default(0) },
    update: { name: name(60), displayOrder: Joi.number().integer().min(0).max(1000) },
  },
  sections: {
    create: {
      standardId: uuidSchema.required(),
      name: name(30).required(),
      capacity: Joi.number().integer().min(1).max(500),
      classTeacherId: uuidSchema,
    },
    update: {
      name: name(30),
      capacity: Joi.number().integer().min(1).max(500).allow(null),
      // One class teacher per section; a teacher leads at most one section (409 DUPLICATE_RESOURCE).
      classTeacherId: uuidSchema.allow(null),
    },
  },
  courses: {
    create: {
      name: name(120).min(2).required(),
      code,
      description: Joi.string().trim().max(2000),
      durationMonths: Joi.number().integer().min(1).max(120),
    },
    update: {
      name: name(120).min(2),
      code: code.allow(null),
      description: Joi.string().trim().max(2000).allow(null),
      durationMonths: Joi.number().integer().min(1).max(120).allow(null),
    },
  },
  batches: {
    create: {
      courseId: uuidSchema.required(),
      name: name(60).required(),
      startTime: clock,
      endTime: clock,
      daysOfWeek: Joi.array().items(Joi.number().integer().min(1).max(7)).unique().max(7).default([]),
      capacity: Joi.number().integer().min(1).max(1000),
    },
    update: {
      name: name(60),
      startTime: clock.allow(null),
      endTime: clock.allow(null),
      daysOfWeek: Joi.array().items(Joi.number().integer().min(1).max(7)).unique().max(7),
      capacity: Joi.number().integer().min(1).max(1000).allow(null),
    },
  },
  subjects: {
    create: { name: name(100).required(), code, standardId: uuidSchema, courseId: uuidSchema },
    update: { name: name(100), code: code.allow(null) },
  },
};

const withPairRules = (entity, schema) => {
  if (entity === 'sessions') {
    return schema.custom((value, helpers) =>
      value.startsOn && value.endsOn && value.endsOn <= value.startsOn
        ? helpers.message('endsOn must be after startsOn')
        : value,
    );
  }
  if (entity === 'batches') {
    return schema
      .and('startTime', 'endTime')
      .custom((value, helpers) =>
        value.startTime && value.endTime && value.endTime <= value.startTime
          ? helpers.message('endTime must be after startTime')
          : value,
      );
  }
  if (entity === 'subjects') {
    return schema.oxor('standardId', 'courseId');
  }
  return schema;
};

export const academicSchemas = Object.fromEntries(
  ACADEMIC_ENTITIES.map((entity) => [
    entity,
    {
      create: withPairRules(entity, Joi.object(shapes[entity].create)),
      update: withPairRules(
        entity,
        Joi.object({ ...shapes[entity].update, version: Joi.number().integer().min(1).required() }).min(2),
      ),
    },
  ]),
);

export const entityParamSchema = Joi.object({
  entity: Joi.string()
    .valid(...ACADEMIC_ENTITIES)
    .required(),
});
export const entityIdParamSchema = entityParamSchema.keys({ id: uuidSchema.required() });

export const listQuerySchema = paginationQuerySchema(['name', 'createdAt', 'displayOrder', 'startsOn']).keys({
  standardId: uuidSchema,
  courseId: uuidSchema,
  sortOrder: Joi.string().trim().lowercase().valid('asc', 'desc').default('asc'),
});

export const deleteBodySchema = Joi.object({ version: Joi.number().integer().min(1).required() });
