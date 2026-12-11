import {
  ownerInvitationLink as ownerInvitationLinkService,
  resendOwnerInvitation as resendOwnerInvitationService,
} from '../../../../modules/invitation/invitation.service.js';
import {
  createInstitute,
  getProvisioningStatus,
  retryProvisioning as retryProvisioningService,
  getInstituteDetail,
  listInstitutes,
  rotateInstituteQr,
  setInstituteStatus,
  updateInstitute,
} from '../../../../modules/institute/institute.service.js';
import { INSTITUTE_STATUS } from '../../../../shared/constants/app.constants.js';
import { sendPaginated, sendSuccess } from '../../../../shared/http/response.js';

export const create = async (req, res) => {
  const data = await createInstitute(req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, {
    statusCode: data.replayed ? 200 : 201,
    message: data.replayed ? 'Institute already provisioned for this request.' : 'Institute provisioned successfully.',
    data,
  });
};

export const list = async (req, res) => {
  const result = await listInstitutes(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Institutes retrieved.', ...result });
};

export const getById = async (req, res) => {
  const data = await getInstituteDetail(req.params.id, { actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Institute details retrieved.', data });
};

export const update = async (req, res) => {
  const data = await updateInstitute(req.params.id, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Institute updated.', data });
};

export const activate = async (req, res) => {
  const data = await setInstituteStatus(req.params.id, INSTITUTE_STATUS.ACTIVE, req.body.version, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Institute activated.', data });
};

export const suspend = async (req, res) => {
  const data = await setInstituteStatus(req.params.id, INSTITUTE_STATUS.SUSPENDED, req.body.version, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Institute suspended.', data });
};

export const rotateQr = async (req, res) => {
  const data = await rotateInstituteQr(req.params.id, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Registration QR rotated.', data });
};

export const resendOwnerInvitation = async (req, res) => {
  const data = await resendOwnerInvitationService(req.params.id, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Owner invitation queued.', data });
};

export const provisioningStatus = async (req, res) => {
  const data = await getProvisioningStatus(req.params.id, { actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Provisioning status retrieved.', data });
};

export const retryProvisioning = async (req, res) => {
  const data = await retryProvisioningService(req.params.id, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Provisioning retried.', data });
};

export const ownerInvitationLink = async (req, res) => {
  const data = await ownerInvitationLinkService(req.params.id, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Invitation link created. Earlier links no longer work.', data });
};
