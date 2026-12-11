import {
  operatorCreateBranch,
  operatorListBranches,
  operatorUpdateBranch,
} from '../../../../modules/branch/branch.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

const operatorOf = (req) => ({
  actorId: req.auth.actorId,
  ipAddress: req.ip,
  userAgent: req.get('user-agent') || null,
});

export const list = async (req, res) => {
  const data = await operatorListBranches(req.params.id, operatorOf(req));
  return sendSuccess(res, { message: 'Branches retrieved.', data });
};

export const create = async (req, res) => {
  const data = await operatorCreateBranch(req.params.id, operatorOf(req), req.body);
  return sendSuccess(res, { statusCode: 201, message: 'Branch created.', data });
};

export const update = async (req, res) => {
  const data = await operatorUpdateBranch(req.params.id, operatorOf(req), req.params.branchId, req.body);
  return sendSuccess(res, { message: 'Branch updated.', data });
};
