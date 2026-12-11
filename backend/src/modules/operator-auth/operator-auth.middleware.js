import { ERROR_CODES, PORTAL_AUDIENCES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { createAuthenticateMiddleware } from '../../shared/middlewares/authenticate.middleware.js';
import { loadOperatorActor } from './operator-auth.service.js';

/** Valid operator session, MFA not yet required. Only for MFA enrolment and profile/logout routes. */
export const requireOperatorSession = createAuthenticateMiddleware({
  audience: PORTAL_AUDIENCES.OPERATOR,
  loadActor: loadOperatorActor,
});

const requireMfaVerified = (req, res, next) => {
  if (!req.auth?.mfaVerified) {
    return next(
      new AppError('Multi-factor authentication is required for operator access.', {
        statusCode: 403,
        code: ERROR_CODES.MFA_REQUIRED,
      }),
    );
  }
  return next();
};

/** Default guard for every operator route: live session + MFA verified (ARCHITECTURE §3 step 1). */
export const requireOperatorAuth = [requireOperatorSession, requireMfaVerified];

/** For credential-changing actions: password + TOTP re-entered within the last few minutes. */
export const requireRecentOperatorAuth = (req, res, next) => {
  if (!req.auth?.recentlyAuthenticated) {
    return next(
      new AppError('Please re-enter your password and verification code to continue.', {
        statusCode: 403,
        code: ERROR_CODES.REAUTHENTICATION_REQUIRED,
      }),
    );
  }
  return next();
};
