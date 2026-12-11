import {
  listIntegrations,
  listProviders,
  saveIntegration,
} from '../../../../modules/integration/integration.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

const operatorOf = (req) => ({
  actorId: req.auth.actorId,
  ipAddress: req.ip,
  userAgent: req.get('user-agent') || null,
});

export const providers = async (req, res) =>
  sendSuccess(res, { message: 'Integration providers retrieved.', data: listProviders() });

export const list = async (req, res) => {
  const data = await listIntegrations(req.params.id, operatorOf(req));
  return sendSuccess(res, { message: 'Integrations retrieved.', data });
};

export const save = async (req, res) => {
  const data = await saveIntegration(req.params.id, req.params.channel, req.body, operatorOf(req));
  return sendSuccess(res, { message: 'Integration saved.', data });
};
