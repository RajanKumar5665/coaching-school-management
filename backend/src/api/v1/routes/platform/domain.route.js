import { Router } from 'express';
import Joi from 'joi';

import {
  addCustomDomainSchema,
  listDomainsQuerySchema,
  updateDomainStatusSchema,
} from '../../../../modules/domain/domain.validation.js';
import { requireOperatorAuth } from '../../../../modules/operator-auth/operator-auth.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { uuidSchema } from '../../../../shared/validators/common.validator.js';
import * as domainController from '../../controllers/platform/domain.controller.js';

const router = Router();
const instituteParamSchema = Joi.object({ instituteId: uuidSchema.required() });
const domainParamSchema = Joi.object({ domainId: uuidSchema.required() });

router.use(requireOperatorAuth);

router.get('/', validate({ query: listDomainsQuerySchema }), domainController.list);
router.post(
  '/institutes/:instituteId',
  validate({ params: instituteParamSchema, body: addCustomDomainSchema }),
  domainController.addCustom,
);
router.post('/:domainId/verify', validate({ params: domainParamSchema }), domainController.verify);
router.patch(
  '/:domainId',
  validate({ params: domainParamSchema, body: updateDomainStatusSchema }),
  domainController.updateStatus,
);

export default router;
