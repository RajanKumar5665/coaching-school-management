import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

export const NOTICE_AUDIENCES = Object.freeze(['ALL', 'STANDARD', 'SECTION', 'COURSE', 'BATCH']);
export const NOTICE_STATUSES = Object.freeze(['PUBLISHED', 'ARCHIVED']);

const title = Joi.string().trim().min(3).max(150);
const body = Joi.string().trim().min(1).max(4000);
const version = Joi.number().integer().min(1);

export const createNoticeSchema = Joi.object({
  audience: Joi.string()
    .valid(...NOTICE_AUDIENCES)
    .required(),
  // The class, section, course or batch for a class notice.
  targetId: uuidSchema.when('audience', { is: 'ALL', then: Joi.forbidden(), otherwise: Joi.required() }),
  // For a notice to all students: one branch, or omit (null) for every branch.
  branchId: uuidSchema.allow(null).when('audience', { is: 'ALL', otherwise: Joi.forbidden() }),
  title: title.required(),
  body: body.required(),
  pinned: Joi.boolean().default(false),
  // Schedule for later (up to 60 days ahead); omit to publish now.
  publishAt: Joi.date().iso().allow(null),
  expiresOn: isoDateOnlySchema.allow(null),
});

export const updateNoticeSchema = Joi.object({
  version: version.required(),
  title,
  body,
  pinned: Joi.boolean(),
  expiresOn: isoDateOnlySchema.allow(null),
}).min(2);

export const archiveNoticeSchema = Joi.object({ version: version.required() });

export const noticeParamSchema = Joi.object({ noticeId: uuidSchema.required() });

export const listNoticesQuerySchema = paginationQuerySchema(['publishAt']).keys({
  status: Joi.string().valid(...NOTICE_STATUSES),
  audience: Joi.string().valid(...NOTICE_AUDIENCES),
  search: Joi.string().trim().max(80).allow(''),
  mine: Joi.boolean().default(false),
});
