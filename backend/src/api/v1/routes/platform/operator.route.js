import { Router } from 'express';
import Joi from 'joi';

import {
  createAnnouncementSchema,
  listAuditLogsQuerySchema,
  listTicketsQuerySchema,
  settingKeyParamSchema,
  updateAnnouncementSchema,
  updateSettingSchema,
  updateTicketSchema,
} from '../../../../modules/operator/operator.validation.js';
import { requireOperatorAuth } from '../../../../modules/operator-auth/operator-auth.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { paginationQuerySchema, uuidSchema } from '../../../../shared/validators/common.validator.js';
import * as operatorController from '../../controllers/platform/operator.controller.js';

const router = Router();
const ticketParamSchema = Joi.object({ ticketId: uuidSchema.required() });
const idParamSchema = Joi.object({ id: uuidSchema.required() });

router.use(requireOperatorAuth);

router.get('/overview', operatorController.getOverview);
router.get('/dashboard', operatorController.getDashboard);
router.get('/support-tickets', validate({ query: listTicketsQuerySchema }), operatorController.getTickets);
router.patch(
  '/support-tickets/:ticketId',
  validate({ params: ticketParamSchema, body: updateTicketSchema }),
  operatorController.patchTicket,
);

router.get(
  '/announcements',
  validate({ query: paginationQuerySchema(['createdAt']) }),
  operatorController.getAnnouncements,
);
router.post('/announcements', validate({ body: createAnnouncementSchema }), operatorController.postAnnouncement);
router.patch(
  '/announcements/:id',
  validate({ params: idParamSchema, body: updateAnnouncementSchema }),
  operatorController.patchAnnouncement,
);

router.get('/settings', operatorController.getSettings);
router.put(
  '/settings/:key',
  validate({ params: settingKeyParamSchema, body: updateSettingSchema }),
  operatorController.putSetting,
);

router.get('/audit-logs', validate({ query: listAuditLogsQuerySchema }), operatorController.getAuditLogs);

export default router;
