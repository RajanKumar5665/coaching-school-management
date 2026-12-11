import { Router } from 'express';

import {
  requireInstituteAuth,
  requireTenantAuth,
  resolveInstituteContext,
} from '../../../modules/auth/auth.middleware.js';
import {
  instituteHeaderSchema,
  otpRequestSchema,
  otpVerifySchema,
  passwordLoginSchema,
  refreshSchema,
} from '../../../modules/auth/auth.validation.js';
import { createAuthRateLimiter } from '../../../shared/middlewares/rate-limit.middleware.js';
import { validate } from '../../../shared/middlewares/validate.middleware.js';
import * as authController from '../controllers/auth.controller.js';
import { acceptInvitationSchema } from '../../../modules/invitation/invitation.validation.js';

const invitationLimiter = createAuthRateLimiter({ max: 10, keyExtractor: (req) => req.body?.token?.slice(0, 16) });

const router = Router();

const passwordLimiter = createAuthRateLimiter({
  max: 15,
  keyExtractor: (req) => req.body?.email,
});

const otpLimiter = createAuthRateLimiter({
  max: 8,
  keyExtractor: (req) => req.body?.phone,
});

router.post('/login', validate({ body: passwordLoginSchema }), passwordLimiter, authController.loginPassword);

router.post('/otp/request', validate({ body: otpRequestSchema }), otpLimiter, authController.requestOtp);

router.post('/otp/verify', validate({ body: otpVerifySchema }), otpLimiter, authController.verifyOtp);

router.post(
  '/invitations/accept',
  validate({ body: acceptInvitationSchema }),
  invitationLimiter,
  authController.acceptInvitation,
);

router.post('/refresh', validate({ body: refreshSchema }), authController.refresh);
router.post('/logout', validate({ body: refreshSchema }), authController.logoutSession);

router.post('/logout-all', requireTenantAuth, authController.logoutAllSessions);
router.get('/sessions', requireTenantAuth, authController.getSessions);
router.get('/me', requireTenantAuth, authController.getMe);

router.get(
  '/institute-context',
  requireInstituteAuth,
  validate({ headers: instituteHeaderSchema }),
  resolveInstituteContext,
  authController.getInstituteContext,
);

export default router;
