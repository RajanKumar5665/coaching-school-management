import {
  addCustomDomain,
  listDomains,
  updateDomainStatus,
  verifyDomain,
} from '../../../../modules/domain/domain.service.js';
import { sendPaginated, sendSuccess } from '../../../../shared/http/response.js';

export const list = async (req, res) => {
  const result = await listDomains(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Domains retrieved.', ...result });
};

export const addCustom = async (req, res) => {
  const data = await addCustomDomain(req.params.instituteId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Custom domain added.', data });
};

export const verify = async (req, res) => {
  const data = await verifyDomain(req.params.domainId, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Domain verification checked.', data });
};

export const updateStatus = async (req, res) => {
  const data = await updateDomainStatus(req.params.domainId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Domain status updated.', data });
};
