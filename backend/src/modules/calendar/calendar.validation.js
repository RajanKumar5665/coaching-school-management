import Joi from 'joi';

import { isoDateOnlySchema, uuidSchema } from '../../shared/validators/common.validator.js';

export const EVENT_KINDS = Object.freeze(['HOLIDAY', 'VACATION', 'EXAM', 'EVENT', 'MEETING', 'OTHER']);

const kind = Joi.string().valid(...EVENT_KINDS);
const title = Joi.string().trim().min(2).max(120);
const description = Joi.string().trim().max(1000).allow(null, '').empty('');
const endsOnOrAfterStart = (value, helpers) =>
  value.startsOn && value.endsOn && value.endsOn < value.startsOn
    ? helpers.message('The event must end on or after its start date.')
    : value;
const notTooLong = (value, helpers) =>
  value.startsOn && value.endsOn && (Date.parse(value.endsOn) - Date.parse(value.startsOn)) / 86400000 > 366
    ? helpers.message('An event can last at most a year.')
    : value;

export const listEventsQuerySchema = Joi.object({
  from: isoDateOnlySchema.required(),
  to: isoDateOnlySchema.required(),
  kind,
}).custom((value, helpers) =>
  value.to < value.from || (Date.parse(value.to) - Date.parse(value.from)) / 86400000 > 400
    ? helpers.message('Choose a range of up to 400 days.')
    : value,
);

export const createEventSchema = Joi.object({
  title: title.required(),
  kind: kind.required(),
  startsOn: isoDateOnlySchema.required(),
  endsOn: isoDateOnlySchema.required(),
  // Omit (or null) for an event of every branch.
  branchId: uuidSchema.allow(null),
  academicSessionId: uuidSchema.allow(null),
  description,
})
  .custom(endsOnOrAfterStart)
  .custom(notTooLong);

export const updateEventSchema = Joi.object({
  version: Joi.number().integer().min(1).required(),
  title,
  kind,
  startsOn: isoDateOnlySchema,
  endsOn: isoDateOnlySchema,
  branchId: uuidSchema.allow(null),
  academicSessionId: uuidSchema.allow(null),
  description,
})
  .min(2)
  .custom(endsOnOrAfterStart)
  .custom(notTooLong);

export const eventParamSchema = Joi.object({ eventId: uuidSchema.required() });
export const versionBodySchema = Joi.object({ version: Joi.number().integer().min(1).required() });
