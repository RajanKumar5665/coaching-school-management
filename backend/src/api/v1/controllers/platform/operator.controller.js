import { getVendorDashboard } from '../../../../modules/operator/operator-dashboard.service.js';
import {
  createAnnouncement,
  getDashboardOverview,
  getPlatformSettings,
  listAnnouncements,
  listAuditLogs,
  listSupportTickets,
  updateAnnouncement,
  updatePlatformSetting,
  updateSupportTicket,
} from '../../../../modules/operator/operator.service.js';
import { sendPaginated, sendSuccess } from '../../../../shared/http/response.js';

export const getOverview = async (req, res) => {
  const data = await getDashboardOverview({ actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Operator overview loaded.', data });
};

export const getTickets = async (req, res) => {
  const result = await listSupportTickets(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Support tickets retrieved.', ...result });
};

export const patchTicket = async (req, res) => {
  const data = await updateSupportTicket(req.params.ticketId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Support ticket updated.', data });
};

export const getAnnouncements = async (req, res) => {
  const result = await listAnnouncements(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Announcements retrieved.', ...result });
};

export const postAnnouncement = async (req, res) => {
  const data = await createAnnouncement(req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Announcement created.', data });
};

export const patchAnnouncement = async (req, res) => {
  const data = await updateAnnouncement(req.params.id, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Announcement updated.', data });
};

export const getSettings = async (req, res) => {
  const data = await getPlatformSettings({ actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Platform settings retrieved.', data });
};

export const putSetting = async (req, res) => {
  const data = await updatePlatformSetting(req.params.key, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Platform setting updated.', data });
};

export const getAuditLogs = async (req, res) => {
  const result = await listAuditLogs(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Audit logs retrieved.', ...result });
};

export const getDashboard = async (req, res) => {
  const data = await getVendorDashboard({ actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Vendor dashboard retrieved.', data });
};
