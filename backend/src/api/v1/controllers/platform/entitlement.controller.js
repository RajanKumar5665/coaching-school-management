import {
  listModuleCatalog,
  listModulesForOperator,
  setInstituteModules,
} from '../../../../modules/entitlement/entitlement.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

export const listModules = async (req, res) => {
  const data = await listModulesForOperator(req.params.id, { actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Institute modules retrieved.', data });
};

export const setModules = async (req, res) => {
  const data = await setInstituteModules(req.params.id, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Institute modules updated.', data });
};

export const catalog = async (req, res) => {
  const data = await listModuleCatalog();
  return sendSuccess(res, { message: 'Module catalogue retrieved.', data });
};
