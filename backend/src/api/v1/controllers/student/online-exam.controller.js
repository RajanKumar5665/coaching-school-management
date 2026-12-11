import * as online from '../../../../modules/examination/online-exam.service.js';
import { respond } from '../institute/context.js';

// Student portal: every call acts on the signed-in student's own record (resolved from the account).
export const tests = respond((ctx) => online.listMyTests(ctx), { message: 'Tests retrieved.' });
export const start = respond((ctx, req) => online.startAttempt(ctx, req.params.paperId), {
  message: 'Test started.',
});
export const attempt = respond((ctx, req) => online.getAttempt(ctx, req.params.attemptId), {
  message: 'Attempt retrieved.',
});
export const saveAnswer = respond((ctx, req) => online.saveAnswer(ctx, req.params.attemptId, req.body), {
  message: 'Answer saved.',
});
export const submit = respond((ctx, req) => online.submitAttempt(ctx, req.params.attemptId), {
  message: 'Test submitted.',
});
export const results = respond((ctx) => online.listMyResults(ctx), { message: 'Results retrieved.' });
