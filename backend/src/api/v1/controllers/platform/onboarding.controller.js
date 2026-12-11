import { operatorGetChecklist, operatorSetRequirements } from '../../../../modules/institution/onboarding.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

const operatorOf = (req) => ({
  actorId: req.auth.actorId,
  ipAddress: req.ip,
  userAgent: req.get('user-agent') || null,
});

export const get = async (req, res) => {
  const data = await operatorGetChecklist(req.params.id, operatorOf(req));
  return sendSuccess(res, { message: 'Setup checklist retrieved.', data });
};

export const setRequirements = async (req, res) => {
  const data = await operatorSetRequirements(req.params.id, operatorOf(req), req.body);
  return sendSuccess(res, { message: 'Setup requirements saved.', data });
};
