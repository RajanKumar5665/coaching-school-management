import {
  confirmMfaEnrollment,
  loginOperator,
  logoutOperator,
  reauthenticateOperator,
  refreshOperatorSession,
  startMfaEnrollment,
  verifyOperatorMfa,
} from '../../../../modules/operator-auth/operator-auth.service.js';
import { sendSuccess } from '../../../../shared/http/response.js';

const requestMeta = (req) => ({ ipAddress: req.ip, userAgent: req.get('user-agent') || null });

export const login = async (req, res) => {
  const data = await loginOperator({ ...req.body, ...requestMeta(req) });
  const message = data.mfaRequired
    ? 'Enter the code from your authenticator app.'
    : 'Set up multi-factor authentication to continue.';
  return sendSuccess(res, { message, data });
};

export const verifyMfa = async (req, res) => {
  const data = await verifyOperatorMfa({ ...req.body, ...requestMeta(req) });
  return sendSuccess(res, { message: 'Operator signed in successfully.', data });
};

export const startMfaSetup = async (req, res) => {
  const data = await startMfaEnrollment(req.auth);
  return sendSuccess(res, { message: 'Scan the code in your authenticator app, then confirm a code.', data });
};

export const enableMfa = async (req, res) => {
  const data = await confirmMfaEnrollment(req.auth, req.body);
  return sendSuccess(res, { message: 'Multi-factor authentication enabled.', data });
};

export const reauth = async (req, res) => {
  const data = await reauthenticateOperator(req.auth, req.body);
  return sendSuccess(res, { message: 'Re-authenticated.', data });
};

export const refresh = async (req, res) => {
  const data = await refreshOperatorSession({ ...req.body, ...requestMeta(req) });
  return sendSuccess(res, { message: 'Session refreshed.', data });
};

export const logout = async (req, res) => {
  const data = await logoutOperator(req.body);
  return sendSuccess(res, { message: 'Logged out successfully.', data });
};

export const getMe = async (req, res) =>
  sendSuccess(res, {
    message: 'Operator profile loaded.',
    data: { operator: req.auth.operator, mfaVerified: req.auth.mfaVerified },
  });
