import * as online from '../../../../modules/examination/online-exam.service.js';
import { respond } from './context.js';

const p = (req) => req.params;

export const listQuestions = respond((ctx, req) => online.listQuestions(ctx, req.query), {
  message: 'Questions retrieved.',
});
export const getQuestion = respond((ctx, req) => online.getQuestion(ctx, p(req).questionId), {
  message: 'Question retrieved.',
});
export const createQuestion = respond((ctx, req) => online.createQuestion(ctx, req.body), {
  status: 201,
  message: 'Question added to the bank.',
});
export const updateQuestion = respond((ctx, req) => online.updateQuestion(ctx, p(req).questionId, req.body), {
  message: 'Question updated.',
});

export const listPaperQuestions = respond((ctx, req) => online.listPaperQuestions(ctx, p(req).examId, p(req).paperId), {
  message: 'Test questions retrieved.',
});
export const addPaperQuestions = respond(
  (ctx, req) => online.addPaperQuestions(ctx, p(req).examId, p(req).paperId, req.body),
  { message: 'Questions added to the test.' },
);
export const removePaperQuestion = respond(
  (ctx, req) => online.removePaperQuestion(ctx, p(req).examId, p(req).paperId, p(req).paperQuestionId),
  { message: 'Question removed from the test.' },
);
export const listAttempts = respond((ctx, req) => online.listAttempts(ctx, p(req).examId, p(req).paperId), {
  message: 'Attempts retrieved.',
});
