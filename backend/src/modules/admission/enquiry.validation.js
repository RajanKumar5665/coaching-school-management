import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { GENDERS } from '../student/student.constants.js';

export const ENQUIRY_SOURCES = Object.freeze([
  'WALK_IN',
  'PHONE',
  'WEBSITE',
  'REFERRAL',
  'SOCIAL_MEDIA',
  'ADVERTISEMENT',
  'EVENT',
  'OTHER',
]);
export const ENQUIRY_STATUSES = Object.freeze([
  'NEW',
  'CONTACTED',
  'VISIT_SCHEDULED',
  'FOLLOW_UP',
  'CONVERTED',
  'LOST',
]);
export const FOLLOW_UP_CHANNELS = Object.freeze(['CALL', 'VISIT', 'WHATSAPP', 'SMS', 'EMAIL', 'OTHER']);
// Statuses a follow-up may set (NEW is only the starting state; CONVERTED comes from conversion).
const FOLLOW_UP_STATUSES = ['CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP', 'LOST'];

const mobile = Joi.string()
  .trim()
  .pattern(/^[6-9]\d{9}$/)
  .messages({ 'string.pattern.base': 'Enter a 10-digit Indian mobile number.' });
const version = Joi.number().integer().min(1).required();

const details = {
  studentName: Joi.string().trim().min(1).max(150),
  guardianName: Joi.string().trim().max(150).allow(''),
  phone: mobile,
  email: Joi.string().trim().lowercase().email().max(254).allow(''),
  standardId: uuidSchema.allow(null),
  courseId: uuidSchema.allow(null),
  source: Joi.string().valid(...ENQUIRY_SOURCES),
  counsellorMemberId: uuidSchema.allow(null),
  nextFollowUpOn: isoDateOnlySchema.allow(null),
  notes: Joi.string().trim().max(2000).allow(''),
};

export const createEnquirySchema = Joi.object({
  ...details,
  studentName: details.studentName.required(),
  phone: details.phone.required(),
  source: details.source.required(),
}).oxor('standardId', 'courseId');

// Interest is a class or a course: setting one clears the other (checked again in the service).
export const updateEnquirySchema = Joi.object({ ...details, version }).min(2);

export const listEnquiriesQuerySchema = paginationQuerySchema(['createdAt', 'nextFollowUpOn', 'studentName']).keys({
  status: Joi.string().valid(...ENQUIRY_STATUSES),
  source: Joi.string().valid(...ENQUIRY_SOURCES),
  counsellorMemberId: uuidSchema,
  mine: Joi.boolean().default(false),
  open: Joi.boolean().default(false),
  due: Joi.string().valid('TODAY', 'OVERDUE', 'UPCOMING'),
  search: Joi.string().trim().min(1).max(100),
});

export const enquiryParamSchema = Joi.object({ enquiryId: uuidSchema.required() });

export const followUpSchema = Joi.object({
  channel: Joi.string()
    .valid(...FOLLOW_UP_CHANNELS)
    .required(),
  note: Joi.string().trim().min(2).max(1000).required(),
  status: Joi.string()
    .valid(...FOLLOW_UP_STATUSES)
    .required(),
  nextFollowUpOn: isoDateOnlySchema.when('status', { is: 'LOST', then: Joi.forbidden() }),
  lostReason: Joi.string().trim().min(3).max(500).when('status', {
    is: 'LOST',
    then: Joi.required(),
    otherwise: Joi.forbidden(),
  }),
});

export const convertEnquirySchema = Joi.object({
  version,
  gender: Joi.string().valid(...GENDERS),
  dateOfBirth: isoDateOnlySchema,
  studentPhone: mobile,
  address: Joi.string().trim().max(500),
  batchId: uuidSchema,
  note: Joi.string().trim().min(2).max(1000),
});

export const archiveEnquirySchema = Joi.object({ version });
