import Joi from 'joi';

import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { ANNOUNCEMENT_TARGET_SCOPES, TICKET_PRIORITIES, TICKET_STATUSES } from './operator.constants.js';

export const listTicketsQuerySchema = paginationQuerySchema(['createdAt', 'priority', 'status']).keys({
  status: Joi.string()
    .valid(...TICKET_STATUSES)
    .optional(),
  priority: Joi.string()
    .valid(...TICKET_PRIORITIES)
    .optional(),
});

export const updateTicketSchema = Joi.object({
  status: Joi.string()
    .valid(...TICKET_STATUSES)
    .optional(),
  assignedOperatorId: uuidSchema.optional().allow(null),
  resolutionNote: Joi.string().trim().max(2000).optional().allow('', null),
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});

export const createAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(3).max(200).required(),
  body: Joi.string().trim().min(5).max(5000).required(),
  targetScope: Joi.string()
    .valid(...ANNOUNCEMENT_TARGET_SCOPES)
    .default('ALL'),
  isPublished: Joi.boolean().default(false),
});

export const updateAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(3).max(200).optional(),
  body: Joi.string().trim().min(5).max(5000).optional(),
  targetScope: Joi.string()
    .valid(...ANNOUNCEMENT_TARGET_SCOPES)
    .optional(),
  isPublished: Joi.boolean().optional(),
  version: Joi.number().integer().min(1).max(1_000_000).required(),
});

export const settingKeyParamSchema = Joi.object({
  key: Joi.string()
    .trim()
    .pattern(/^[a-z0-9_]{2,100}$/)
    .required(),
});

export const updateSettingSchema = Joi.object({
  value: Joi.object().max(50).required(),
});

export const listAuditLogsQuerySchema = paginationQuerySchema(['createdAt', 'action']).keys({
  instituteId: uuidSchema.optional(),
  action: Joi.string().trim().max(120).optional(),
});
