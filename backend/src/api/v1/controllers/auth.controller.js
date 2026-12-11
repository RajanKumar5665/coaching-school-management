import { acceptInvitation as acceptInvitationService } from '../../../modules/invitation/invitation.service.js';
import {
  listMySessions,
  loginWithPassword,
  logout,
  logoutAll,
  refreshSession,
  requestMobileOtp,
  verifyMobileOtp,
} from '../../../modules/auth/auth.service.js';
import { getProfile } from '../../../modules/user/user.service.js';
import { sendSuccess } from '../../../shared/http/response.js';

export const loginPassword = async (req, res) => {
  const data = await loginWithPassword({
    ...req.body,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Signed in successfully.', data });
};

export const requestOtp = async (req, res) => {
  const data = await requestMobileOtp(req.body);
  return sendSuccess(res, { message: 'OTP sent successfully.', data });
};

export const verifyOtp = async (req, res) => {
  const data = await verifyMobileOtp({
    ...req.body,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'OTP verified successfully.', data });
};

export const refresh = async (req, res) => {
  const data = await refreshSession({
    ...req.body,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Session refreshed.', data });
};

export const logoutSession = async (req, res) => {
  const data = await logout(req.body);
  return sendSuccess(res, { message: 'Logged out successfully.', data });
};

export const logoutAllSessions = async (req, res) => {
  const data = await logoutAll(req.auth.actorId);
  return sendSuccess(res, { message: 'All sessions revoked.', data });
};

export const getSessions = async (req, res) => {
  const sessions = await listMySessions(req.auth.actorId);
  return sendSuccess(res, { message: 'Active sessions retrieved.', data: { sessions } });
};

export const getMe = async (req, res) => {
  const data = await getProfile(req.auth.actorId);
  return sendSuccess(res, { message: 'User profile loaded.', data });
};

export const getInstituteContext = async (req, res) =>
  sendSuccess(res, {
    message: 'Institute context resolved.',
    data: { context: req.instituteContext },
  });

export const acceptInvitation = async (req, res) => {
  const data = await acceptInvitationService({
    ...req.body,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Account activated. You can now sign in.', data });
};
