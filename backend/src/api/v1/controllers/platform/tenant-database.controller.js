import {
  getDatabaseStatus,
  reverifyDatabase,
  rotateDatabaseCredentials,
  verifyDatabaseConnection,
} from '../../../../modules/tenant-database/tenant-database.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

const meta = (req) => ({ actorId: req.auth.actorId, ipAddress: req.ip, userAgent: req.get('user-agent') || null });

export const verify = async (req, res) => {
  const data = await verifyDatabaseConnection(req.body, meta(req));
  return sendSuccess(res, { message: 'Database verified. Use the reference within 15 minutes.', data });
};

export const status = async (req, res) => {
  const data = await getDatabaseStatus(req.params.id, meta(req));
  return sendSuccess(res, { message: 'Database status retrieved.', data });
};

export const reverify = async (req, res) => {
  const data = await reverifyDatabase(req.params.id, meta(req));
  return sendSuccess(res, { message: 'Database re-verified.', data });
};

export const rotate = async (req, res) => {
  const data = await rotateDatabaseCredentials(req.params.id, req.body, meta(req));
  return sendSuccess(res, { message: 'Database credentials rotated.', data });
};
