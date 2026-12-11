import * as ai from '../../../../modules/ai-question/ai-question.service.js';
import * as homework from '../../../../modules/homework/homework.service.js';
import * as portal from '../../../../modules/student-portal/student-portal.service.js';
import { respond, sendPdf, tenantCtx } from '../institute/context.js';

// Student application: every call acts on the signed-in student's own record (resolved from the account).
const p = (req) => req.validated?.params ?? req.params;
const q = (req) => req.validated?.query ?? req.query;
const b = (req) => req.validated?.body ?? req.body;

const pdf = (fn) => async (req, res) => sendPdf(res, await fn(tenantCtx(req), req));

export const home = respond((ctx) => portal.getHome(ctx), { message: 'Home retrieved.' });
export const profile = respond((ctx) => portal.getProfile(ctx), { message: 'Profile retrieved.' });
export const timetable = respond((ctx) => portal.getTimetable(ctx), { message: 'Timetable retrieved.' });
export const calendar = respond((ctx, req) => portal.getCalendar(ctx, q(req)), { message: 'Calendar retrieved.' });
export const attendance = respond((ctx, req) => portal.getAttendance(ctx, q(req)), {
  message: 'Attendance retrieved.',
});

export const fees = respond((ctx) => portal.getFees(ctx), { message: 'Fees retrieved.' });
export const receipt = respond((ctx, req) => portal.getReceipt(ctx, p(req).receiptId), {
  message: 'Receipt retrieved.',
});
export const payInvoice = respond((ctx, req) => portal.payInvoice(ctx, p(req).invoiceId, b(req)), {
  status: 201,
  message: 'Payment order created.',
});
export const confirmPayment = respond((ctx, req) => portal.confirmPayment(ctx, p(req).orderId, b(req)), {
  message: 'Payment checked.',
});

export const homeworkList = respond((ctx, req) => homework.listOwnHomework(ctx, q(req)), {
  message: 'Homework retrieved.',
});
export const homeworkGet = respond((ctx, req) => homework.getOwnHomework(ctx, p(req).homeworkId), {
  message: 'Homework retrieved.',
});
export const homeworkSubmit = respond((ctx, req) => homework.submitOwnHomework(ctx, p(req).homeworkId, b(req)), {
  message: 'Work handed in.',
});
export const homeworkAddFile = respond(
  (ctx, req) => homework.addOwnSubmissionFile(ctx, p(req).homeworkId, req.upload),
  { status: 201, message: 'File attached.' },
);
export const homeworkDownload = respond(
  (ctx, req) => homework.getOwnFileDownload(ctx, p(req).homeworkId, p(req).fileId),
  { message: 'Download link created.' },
);

export const certificates = respond((ctx) => portal.listCertificates(ctx), { message: 'Certificates retrieved.' });
export const certificatePdf = pdf((ctx, req) => portal.certificatePdf(ctx, p(req).documentId));
export const marksheetPdf = pdf((ctx, req) => portal.ownMarksheetPdf(ctx, p(req).examId));
export const idCard = pdf((ctx) => portal.ownIdCard(ctx));

export const notifications = respond((ctx) => portal.getNotifications(ctx), { message: 'Notifications retrieved.' });
export const notificationsSeen = respond((ctx) => portal.markNotificationsSeen(ctx), {
  message: 'Notifications marked as seen.',
});
export const notices = respond((ctx) => portal.getNotices(ctx), { message: 'Notices retrieved.' });

export const practiceList = respond((ctx, req) => ai.listPractice(ctx, q(req)), {
  message: 'Practice quizzes retrieved.',
});
export const practiceCreate = respond((ctx, req) => ai.generatePractice(ctx, req.upload, b(req)), {
  status: 201,
  message: 'Practice quiz ready.',
});
export const practiceGet = respond((ctx, req) => ai.getPractice(ctx, p(req).generationId), {
  message: 'Practice quiz retrieved.',
});
export const practiceSubmit = respond((ctx, req) => ai.submitPractice(ctx, p(req).generationId, b(req)), {
  message: 'Practice quiz checked.',
});
