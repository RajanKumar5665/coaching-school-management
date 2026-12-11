import { Router } from 'express';
import Joi from 'joi';

import { env } from '../../../../config/env.js';
import * as aiv from '../../../../modules/ai-question/ai-question.validation.js';
import {
  requirePermission,
  requireStudentAuth,
  requireStudentMember,
  resolveInstituteContext,
} from '../../../../modules/auth/auth.middleware.js';
import { requireModule } from '../../../../modules/entitlement/entitlement.middleware.js';
import * as ev from '../../../../modules/examination/examination.validation.js';
import * as fv from '../../../../modules/fee/fee.validation.js';
import { HOMEWORK_FILE_MAX_BYTES } from '../../../../modules/homework/homework.service.js';
import * as hw from '../../../../modules/homework/homework.validation.js';
import { requireEntitledForWrites } from '../../../../modules/subscription/subscription.middleware.js';
import { MODULES, PERMISSIONS as P } from '../../../../shared/constants/app.constants.js';
import { singleUpload } from '../../../../shared/middlewares/upload.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { FILE_TYPES } from '../../../../shared/utils/file-sniff.util.js';
import {
  isoDateOnlySchema,
  paginationQuerySchema,
  uuidSchema,
} from '../../../../shared/validators/common.validator.js';
import * as exams from '../../controllers/student/online-exam.controller.js';
import * as portal from '../../controllers/student/portal.controller.js';

// Student portal (aud: 'student'). X-Institute-Id selects the institute; the membership must have the STUDENT
// role, and every call works on the student record linked to the account (never an id from the client).
const router = Router();
router.use(requireStudentAuth, resolveInstituteContext, requireStudentMember, requireEntitledForWrites);

const ownProfile = requirePermission(P.STUDENT_VIEW_OWN_PROFILE);

// Home and profile ---------------------------------------------------------------------------------
router.get('/home', ownProfile, portal.home);
router.get('/profile', ownProfile, portal.profile);
router.get('/id-card', ownProfile, portal.idCard);

// Timetable and calendar ---------------------------------------------------------------------------
router.get(
  '/timetable',
  requireModule(MODULES.ACADEMICS),
  requireModule(MODULES.TIMETABLE),
  ownProfile,
  portal.timetable,
);
router.get(
  '/calendar',
  requireModule(MODULES.TIMETABLE),
  ownProfile,
  validate({
    query: Joi.object({ from: isoDateOnlySchema, to: isoDateOnlySchema }).custom((v, h) =>
      v.from && v.to && (v.to < v.from || (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 > 400)
        ? h.message('Choose a range of up to 400 days.')
        : v,
    ),
  }),
  portal.calendar,
);

// Attendance ---------------------------------------------------------------------------------------
router.get(
  '/attendance',
  requireModule(MODULES.STUDENT_ATTENDANCE),
  requirePermission(P.STUDENT_VIEW_OWN_ATTENDANCE),
  validate({ query: Joi.object({ month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/) }) }),
  portal.attendance,
);

// Fees ---------------------------------------------------------------------------------------------
const ownFees = [requireModule(MODULES.FEES), requirePermission(P.STUDENT_VIEW_OWN_FEES)];
router.get('/fees', ownFees, portal.fees);
router.get('/fees/receipts/:receiptId', ownFees, validate({ params: fv.idParam('receiptId') }), portal.receipt);
router.post(
  '/fees/invoices/:invoiceId/pay',
  ownFees,
  validate({ params: fv.idParam('invoiceId'), body: fv.createOnlineOrderSchema }),
  portal.payInvoice,
);
router.post(
  '/fees/orders/:orderId/verify',
  ownFees,
  validate({ params: fv.idParam('orderId'), body: fv.verifyOnlineOrderSchema }),
  portal.confirmPayment,
);

// Homework -----------------------------------------------------------------------------------------
const ownHomework = [
  requireModule(MODULES.ACADEMICS),
  requireModule(MODULES.ASSIGNMENTS),
  requirePermission(P.STUDENT_SUBMIT_ASSIGNMENTS),
];
const submissionUpload = singleUpload({
  maxBytes: HOMEWORK_FILE_MAX_BYTES,
  allowed: [FILE_TYPES.PDF, FILE_TYPES.JPEG, FILE_TYPES.PNG, FILE_TYPES.WEBP],
});
router.get(
  '/homework',
  ownHomework,
  validate({
    query: paginationQuerySchema(['dueAt']).keys({ due: Joi.string().valid('UPCOMING', 'PAST') }),
  }),
  portal.homeworkList,
);
router.get('/homework/:homeworkId', ownHomework, validate({ params: hw.homeworkParamSchema }), portal.homeworkGet);
router.put(
  '/homework/:homeworkId/submission',
  ownHomework,
  validate({ params: hw.homeworkParamSchema, body: hw.recordSubmissionSchema }),
  portal.homeworkSubmit,
);
router.post(
  '/homework/:homeworkId/submission/files',
  ownHomework,
  validate({ params: hw.homeworkParamSchema }),
  submissionUpload,
  portal.homeworkAddFile,
);
router.get(
  '/homework/:homeworkId/files/:fileId/download',
  ownHomework,
  validate({ params: hw.fileParamSchema }),
  portal.homeworkDownload,
);

// Online tests and results (Phase 7B) --------------------------------------------------------------
const takeExams = [
  requireModule(MODULES.ACADEMICS),
  requireModule(MODULES.EXAMINATIONS),
  requirePermission(P.STUDENT_TAKE_EXAMS),
];
router.get('/exams/tests', takeExams, exams.tests);
router.post('/exams/papers/:paperId/attempt', takeExams, validate({ params: ev.studentPaperParamSchema }), exams.start);
router.get('/exams/attempts/:attemptId', takeExams, validate({ params: ev.attemptParamSchema }), exams.attempt);
router.put(
  '/exams/attempts/:attemptId/answers',
  takeExams,
  validate({ params: ev.attemptParamSchema, body: ev.saveAnswerSchema }),
  exams.saveAnswer,
);
router.post('/exams/attempts/:attemptId/submit', takeExams, validate({ params: ev.attemptParamSchema }), exams.submit);
router.get('/exams/results', takeExams, exams.results);
router.get(
  '/exams/results/:examId/marksheet',
  takeExams,
  requireModule(MODULES.DOCUMENTS),
  validate({ params: Joi.object({ examId: uuidSchema.required() }) }),
  portal.marksheetPdf,
);

// Certificates -------------------------------------------------------------------------------------
router.get('/documents', requireModule(MODULES.DOCUMENTS), ownProfile, portal.certificates);
router.get(
  '/documents/:documentId/pdf',
  requireModule(MODULES.DOCUMENTS),
  ownProfile,
  validate({ params: Joi.object({ documentId: uuidSchema.required() }) }),
  portal.certificatePdf,
);

// Notifications and notices ------------------------------------------------------------------------
router.get('/notifications', ownProfile, portal.notifications);
router.post('/notifications/seen', ownProfile, portal.notificationsSeen);
router.get('/notices', requireModule(MODULES.NOTIFICATIONS), ownProfile, portal.notices);

// AI practice quizzes ------------------------------------------------------------------------------
const practice = [requireModule(MODULES.AI_QUESTIONS), requirePermission(P.STUDENT_TAKE_EXAMS)];
router.get('/practice', practice, validate({ query: paginationQuerySchema(['createdAt']) }), portal.practiceList);
router.post(
  '/practice',
  practice,
  singleUpload({ maxBytes: env.AI_PDF_MAX_MB * 1024 * 1024, allowed: [FILE_TYPES.PDF] }),
  validate({ body: aiv.generatePracticeSchema }),
  portal.practiceCreate,
);
router.get('/practice/:generationId', practice, validate({ params: aiv.generationParamSchema }), portal.practiceGet);
router.post(
  '/practice/:generationId/submit',
  practice,
  validate({ params: aiv.generationParamSchema, body: aiv.submitPracticeSchema }),
  portal.practiceSubmit,
);

export default router;
