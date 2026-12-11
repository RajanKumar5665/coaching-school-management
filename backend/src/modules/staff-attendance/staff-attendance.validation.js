import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

const hhmm = Joi.string()
  .trim()
  .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
  .messages({ 'string.pattern.base': 'Use 24-hour HH:MM time.' });

export const updateSettingsSchema = Joi.object({
  latitude: Joi.number().min(-90).max(90),
  longitude: Joi.number().min(-180).max(180),
  allowedRadiusMeters: Joi.number().integer().min(10).max(5000),
  maxGpsAccuracyMeters: Joi.number().integer().min(5).max(500),
  workingStartTime: hhmm,
  workingEndTime: hhmm,
  checkInWindowStart: hhmm,
  checkInWindowEnd: hhmm,
  lateThresholdMinutes: Joi.number().integer().min(0).max(240),
  halfDayThresholdMinutes: Joi.number().integer().min(60).max(720),
  allowMultipleShifts: Joi.boolean(),
  breakDurationMinutes: Joi.number().integer().min(0).max(180),
  evidenceRetentionDays: Joi.number().integer().min(30).max(1825),
  privacyNoticeText: Joi.string().trim().min(20).max(2000),
  version: Joi.number().integer().min(1).required(),
})
  .and('latitude', 'longitude')
  .min(2);

export const challengeSchema = Joi.object({ action: Joi.string().valid('CHECK_IN', 'CHECK_OUT').required() });

// Multipart text fields (the selfie itself is checked by the upload middleware).
export const punchSchema = Joi.object({
  challengeId: uuidSchema.required(),
  nonce: Joi.string()
    .trim()
    .pattern(/^[A-Za-z0-9_-]{20,64}$/)
    .required(),
  latitude: Joi.number().min(-90).max(90).required(),
  longitude: Joi.number().min(-180).max(180).required(),
  accuracyM: Joi.number().min(0).max(100_000).required(),
  privacyNoticeVersion: Joi.number().integer().min(1).required(),
  // Client-reported signals: recorded as flags, never trusted as proof.
  mockLocation: Joi.boolean().default(false),
  capturedAt: Joi.date().iso(),
});

const range = {
  from: isoDateOnlySchema.required(),
  to: isoDateOnlySchema.required(),
};
const rangeRule = (schema) =>
  schema.custom((value, helpers) => {
    if (value.from > value.to) return helpers.message('"from" must not be after "to".');
    const days = (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000;
    if (days > 366) return helpers.message('The range can be at most one year.');
    return value;
  });

export const myHistoryQuerySchema = rangeRule(Joi.object(range));
export const summaryQuerySchema = rangeRule(Joi.object(range));
export const recordsQuerySchema = rangeRule(
  paginationQuerySchema(['attendanceDate']).keys({
    ...range,
    memberId: uuidSchema,
    status: Joi.string().valid('PRESENT', 'LATE', 'HALF_DAY', 'ABSENT'),
    flagged: Joi.boolean(),
    openOnly: Joi.boolean(),
  }),
);

export const recordParamSchema = Joi.object({ recordId: uuidSchema.required() });
export const correctionParamSchema = Joi.object({ correctionId: uuidSchema.required() });

export const createCorrectionSchema = Joi.object({
  attendanceDate: isoDateOnlySchema.required(),
  requestedCheckInAt: Joi.date().iso().required(),
  requestedCheckOutAt: Joi.date().iso(),
  reason: Joi.string().trim().min(3).max(1000).required(),
});

export const listCorrectionsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  status: Joi.string().valid('PENDING', 'APPROVED', 'REJECTED'),
  mine: Joi.boolean().default(false),
});

export const decideCorrectionSchema = Joi.object({
  decision: Joi.string().valid('APPROVED', 'REJECTED').required(),
  reason: Joi.string().trim().min(3).max(1000).required(),
  version: Joi.number().integer().min(1).required(),
});
