import { Router } from 'express';

import {
  requireOperatorAuth,
  requireOperatorSession,
} from '../../../../modules/operator-auth/operator-auth.middleware.js';
import {
  mfaConfirmSchema,
  mfaVerifySchema,
  operatorLoginSchema,
  operatorRefreshSchema,
  reauthSchema,
} from '../../../../modules/operator-auth/operator-auth.validation.js';
import { createAuthRateLimiter } from '../../../../shared/middlewares/rate-limit.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import * as operatorAuthController from '../../controllers/platform/operator-auth.controller.js';

const router = Router();

const operatorLoginLimiter = createAuthRateLimiter({ max: 10, keyExtractor: (req) => req.body?.email });
const mfaLimiter = createAuthRateLimiter({ max: 10, keyExtractor: (req) => req.body?.challengeToken });
const accountLimiter = createAuthRateLimiter({ max: 10, keyExtractor: (req) => req.auth?.actorId });

// Validation runs BEFORE the account-keyed limiter (AI_RULES §3); the coarse IP limiter ran before parsing.
router.post('/login', validate({ body: operatorLoginSchema }), operatorLoginLimiter, operatorAuthController.login);
router.post('/mfa/verify', validate({ body: mfaVerifySchema }), mfaLimiter, operatorAuthController.verifyMfa);
router.post('/refresh', validate({ body: operatorRefreshSchema }), operatorAuthController.refresh);
router.post('/logout', validate({ body: operatorRefreshSchema }), operatorAuthController.logout);

// Enrolment works on a session that has not passed MFA yet; everything else requires MFA.
router.get('/me', requireOperatorSession, operatorAuthController.getMe);
router.post('/mfa/setup', requireOperatorSession, accountLimiter, operatorAuthController.startMfaSetup);
router.post(
  '/mfa/enable',
  requireOperatorSession,
  validate({ body: mfaConfirmSchema }),
  accountLimiter,
  operatorAuthController.enableMfa,
);
router.post(
  '/reauth',
  requireOperatorAuth,
  validate({ body: reauthSchema }),
  accountLimiter,
  operatorAuthController.reauth,
);

export default router;
