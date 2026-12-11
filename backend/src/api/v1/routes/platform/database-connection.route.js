import { Router } from 'express';

import {
  requireOperatorAuth,
  requireRecentOperatorAuth,
} from '../../../../modules/operator-auth/operator-auth.middleware.js';
import { verifyConnectionSchema } from '../../../../modules/tenant-database/tenant-database.validation.js';
import { createAuthRateLimiter } from '../../../../shared/middlewares/rate-limit.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import * as tenantDatabaseController from '../../controllers/platform/tenant-database.controller.js';

// Not an open connection tester: MFA + recent re-auth, strict per-operator limit, destination allowlist.
const router = Router();
const perOperator = createAuthRateLimiter({ max: 20, keyExtractor: (req) => req.auth?.actorId });

router.post(
  '/verify',
  requireOperatorAuth,
  requireRecentOperatorAuth,
  perOperator,
  validate({ body: verifyConnectionSchema }),
  tenantDatabaseController.verify,
);

export default router;
