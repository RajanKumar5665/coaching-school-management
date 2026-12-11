import * as homework from '../../../../modules/homework/homework.service.js';
import { respond } from './context.js';

const p = (req) => req.params;

export const list = respond((ctx, req) => homework.listHomework(ctx, req.query), { message: 'Homework retrieved.' });
export const get = respond((ctx, req) => homework.getHomework(ctx, p(req).homeworkId), {
  message: 'Homework retrieved.',
});
export const create = respond((ctx, req) => homework.createHomework(ctx, req.body), {
  status: 201,
  message: 'Homework set.',
});
export const update = respond((ctx, req) => homework.updateHomework(ctx, p(req).homeworkId, req.body), {
  message: 'Homework updated.',
});
export const archive = respond((ctx, req) => homework.archiveHomework(ctx, p(req).homeworkId, req.body), {
  message: 'Homework removed.',
});
export const addAttachment = respond((ctx, req) => homework.addAttachment(ctx, p(req).homeworkId, req.upload), {
  status: 201,
  message: 'Attachment added.',
});
export const removeFile = respond((ctx, req) => homework.removeFile(ctx, p(req).homeworkId, p(req).fileId, req.body), {
  message: 'File removed.',
});
export const download = respond((ctx, req) => homework.getFileDownload(ctx, p(req).homeworkId, p(req).fileId), {
  message: 'Download link created.',
});
export const submissions = respond((ctx, req) => homework.listSubmissions(ctx, p(req).homeworkId), {
  message: 'Submissions retrieved.',
});
export const submission = respond((ctx, req) => homework.getSubmission(ctx, p(req).homeworkId, p(req).studentId), {
  message: 'Submission retrieved.',
});
export const recordSubmission = respond(
  (ctx, req) => homework.recordSubmission(ctx, p(req).homeworkId, p(req).studentId, req.body),
  { message: 'Submission saved.' },
);
export const addSubmissionFile = respond(
  (ctx, req) => homework.addSubmissionFile(ctx, p(req).homeworkId, p(req).studentId, req.upload),
  { status: 201, message: 'File added.' },
);
export const review = respond(
  (ctx, req) => homework.reviewSubmission(ctx, p(req).homeworkId, p(req).studentId, req.body),
  { message: 'Review saved.' },
);
