import { Router } from 'express';
import Joi from 'joi';

import {
  createInstituteSchema,
  listInstitutesQuerySchema,
  setInstituteStatusSchema,
  updateInstituteSchema,
} from '../../../../modules/institute/institute.validation.js';
import {
  requireOperatorAuth,
  requireRecentOperatorAuth,
} from '../../../../modules/operator-auth/operator-auth.middleware.js';
import { rotateSchema } from '../../../../modules/tenant-database/tenant-database.validation.js';
import * as tenantDatabaseController from '../../controllers/platform/tenant-database.controller.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { uuidSchema } from '../../../../shared/validators/common.validator.js';
import { setModulesSchema } from '../../../../modules/entitlement/entitlement.validation.js';
import * as entitlementController from '../../controllers/platform/entitlement.controller.js';
import * as branchController from '../../controllers/platform/branch.controller.js';
import * as integrationController from '../../controllers/platform/integration.controller.js';
import * as onboardingController from '../../controllers/platform/onboarding.controller.js';
import { setRequirementsSchema } from '../../../../modules/institution/institution.validation.js';
import {
  integrationParamSchema,
  saveIntegrationSchema,
} from '../../../../modules/integration/integration.validation.js';
import {
  createBranchSchema,
  operatorBranchParamSchema,
  updateBranchSchema,
} from '../../../../modules/branch/branch.validation.js';
import * as instituteController from '../../controllers/platform/institute.controller.js';

const router = Router();
const idParamSchema = Joi.object({ id: uuidSchema.required() });

router.use(requireOperatorAuth);

router.get('/', validate({ query: listInstitutesQuerySchema }), instituteController.list);
// Provider catalogue (before /:id so "integration-providers" is not read as an id).
router.get('/integration-providers', integrationController.providers);
router.get('/module-catalog', entitlementController.catalog);
// Attaching a dedicated database is a credential change: it needs a recent password + TOTP re-entry.
const requireRecentAuthForDedicated = (req, res, next) =>
  req.body.databaseMode === 'DEDICATED' ? requireRecentOperatorAuth(req, res, next) : next();

router.post('/', validate({ body: createInstituteSchema }), requireRecentAuthForDedicated, instituteController.create);
router.get('/:id', validate({ params: idParamSchema }), instituteController.getById);
router.patch('/:id', validate({ params: idParamSchema, body: updateInstituteSchema }), instituteController.update);
router.post(
  '/:id/activate',
  validate({ params: idParamSchema, body: setInstituteStatusSchema }),
  instituteController.activate,
);
router.post(
  '/:id/suspend',
  validate({ params: idParamSchema, body: setInstituteStatusSchema }),
  instituteController.suspend,
);
// A copyable activation link for the owner: it grants an account, so it needs a recent password + code.
router.post(
  '/:id/owner-invitation/link',
  validate({ params: idParamSchema }),
  requireRecentOperatorAuth,
  instituteController.ownerInvitationLink,
);
router.post(
  '/:id/owner-invitation/resend',
  validate({ params: idParamSchema }),
  instituteController.resendOwnerInvitation,
);
router.get('/:id/database', validate({ params: idParamSchema }), tenantDatabaseController.status);
router.post('/:id/database/reverify', validate({ params: idParamSchema }), tenantDatabaseController.reverify);
router.post(
  '/:id/database/rotate',
  validate({ params: idParamSchema, body: rotateSchema }),
  requireRecentOperatorAuth,
  tenantDatabaseController.rotate,
);
router.get('/:id/provisioning', validate({ params: idParamSchema }), instituteController.provisioningStatus);
router.post('/:id/provisioning/retry', validate({ params: idParamSchema }), instituteController.retryProvisioning);
router.get('/:id/modules', validate({ params: idParamSchema }), entitlementController.listModules);
router.put(
  '/:id/modules',
  validate({ params: idParamSchema, body: setModulesSchema }),
  entitlementController.setModules,
);
router.get('/:id/branches', validate({ params: idParamSchema }), branchController.list);
router.post('/:id/branches', validate({ params: idParamSchema, body: createBranchSchema }), branchController.create);
router.patch(
  '/:id/branches/:branchId',
  validate({ params: operatorBranchParamSchema, body: updateBranchSchema }),
  branchController.update,
);
router.get('/:id/onboarding', validate({ params: idParamSchema }), onboardingController.get);
router.put(
  '/:id/onboarding',
  validate({ params: idParamSchema, body: setRequirementsSchema }),
  onboardingController.setRequirements,
);
router.get('/:id/integrations', validate({ params: idParamSchema }), integrationController.list);
// Storing provider credentials is a credential change: recent password + TOTP re-entry, like database URLs.
router.put(
  '/:id/integrations/:channel',
  validate({ params: integrationParamSchema, body: saveIntegrationSchema }),
  requireRecentOperatorAuth,
  integrationController.save,
);
router.post('/:id/qr/rotate', validate({ params: idParamSchema }), instituteController.rotateQr);

export default router;
