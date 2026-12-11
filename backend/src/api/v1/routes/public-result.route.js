import { Router } from 'express';

import { verifyDocument } from '../../../modules/document/public-document.service.js';
import * as publicResults from '../../../modules/examination/public-result.service.js';
import { publicLookupSchema, publicVerifyParamSchema } from '../../../modules/examination/examination.validation.js';
import { createPublicLookupLimiter } from '../../../shared/middlewares/rate-limit.middleware.js';
import { validate } from '../../../shared/middlewares/validate.middleware.js';

// Signed-out result check (Phase 7). No institute header or token: the institute code identifies the
// institute, and results are found only with the student code and date of birth, or a marksheet's
// verification code. Limited per address, and per student or code, to stop guessing.
const router = Router();

const perAddress = createPublicLookupLimiter({ max: 60 });
const perStudent = createPublicLookupLimiter({
  max: 10,
  keyExtractor: (req) => `${req.body?.instituteCode}:${req.body?.studentCode}`,
});
const perCode = createPublicLookupLimiter({ max: 20, keyExtractor: (req) => req.params?.instituteCode });

router.post('/results/lookup', perAddress, validate({ body: publicLookupSchema }), perStudent, async (req, res) => {
  const data = await publicResults.lookupResults(req.body);
  res.json({ success: true, message: 'Results retrieved.', data });
});

router.get(
  '/results/verify/:instituteCode/:verificationCode',
  perAddress,
  validate({ params: publicVerifyParamSchema }),
  perCode,
  async (req, res) => {
    const data = await publicResults.verifyMarksheet(req.params);
    res.json({ success: true, message: 'Marksheet checked.', data });
  },
);

// Issued certificates (Phase 8): the verification code printed on the certificate.
router.get(
  '/documents/verify/:instituteCode/:verificationCode',
  perAddress,
  validate({ params: publicVerifyParamSchema }),
  perCode,
  async (req, res) => {
    const data = await verifyDocument(req.params);
    res.json({ success: true, message: 'Document checked.', data });
  },
);

export default router;
