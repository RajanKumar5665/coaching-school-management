import { Router } from 'express';
import Joi from 'joi';

import { findInstituteByWebAddress } from '../../../modules/institute/public-institute.service.js';
import { SLUG_REGEX } from '../../../modules/institute/institute.validation.js';
import { createPublicLookupLimiter } from '../../../shared/middlewares/rate-limit.middleware.js';
import { validate } from '../../../shared/middlewares/validate.middleware.js';

// Signed-out: name and type of the institute at a web address, for its branded sign-in pages.
const router = Router();
const perAddress = createPublicLookupLimiter({ max: 120 });
const paramsSchema = Joi.object({ webAddress: Joi.string().trim().lowercase().pattern(SLUG_REGEX).required() });

router.get('/institutes/:webAddress', perAddress, validate({ params: paramsSchema }), async (req, res) => {
  const data = await findInstituteByWebAddress(req.params.webAddress);
  res.json({ success: true, message: 'Institute found.', data });
});

export default router;
