import * as exams from '../../../../modules/examination/examination.service.js';
import { respond } from './context.js';

const p = (req) => req.params;

export const listScales = respond((ctx) => exams.listScales(ctx), { message: 'Grading scales retrieved.' });
export const createScale = respond((ctx, req) => exams.createScale(ctx, req.body), {
  status: 201,
  message: 'Grading scale created.',
});
export const updateScale = respond((ctx, req) => exams.updateScale(ctx, p(req).scaleId, req.body), {
  message: 'Grading scale updated.',
});

export const list = respond((ctx, req) => exams.listExams(ctx, req.query), { message: 'Exams retrieved.' });
export const get = respond((ctx, req) => exams.getExam(ctx, p(req).examId), { message: 'Exam retrieved.' });
export const create = respond((ctx, req) => exams.createExam(ctx, req.body), { status: 201, message: 'Exam created.' });
export const update = respond((ctx, req) => exams.updateExam(ctx, p(req).examId, req.body), {
  message: 'Exam updated.',
});
export const remove = respond((ctx, req) => exams.deleteExam(ctx, p(req).examId, req.body), {
  message: 'Exam deleted.',
});

export const addPaper = respond((ctx, req) => exams.addPaper(ctx, p(req).examId, req.body), {
  status: 201,
  message: 'Paper added.',
});
export const updatePaper = respond((ctx, req) => exams.updatePaper(ctx, p(req).examId, p(req).paperId, req.body), {
  message: 'Paper updated.',
});
export const removePaper = respond((ctx, req) => exams.removePaper(ctx, p(req).examId, p(req).paperId, req.body), {
  message: 'Paper removed.',
});

export const changeStatus = respond((ctx, req) => exams.changeStatus(ctx, p(req).examId, req.body), {
  message: 'Exam status changed.',
});
export const publish = respond((ctx, req) => exams.publishExam(ctx, p(req).examId, req.body), {
  message: 'Results published.',
});
export const withdraw = respond((ctx, req) => exams.withdrawPublication(ctx, p(req).examId, req.body), {
  message: 'Publication withdrawn.',
});

export const sheets = respond((ctx, req) => exams.listSheets(ctx, p(req).examId), {
  message: 'Marks sheets retrieved.',
});
export const marksSheet = respond((ctx, req) => exams.getMarksSheet(ctx, p(req).examId, p(req).paperId, req.query), {
  message: 'Marks retrieved.',
});
export const saveMarks = respond((ctx, req) => exams.saveMarks(ctx, p(req).examId, p(req).paperId, req.body), {
  message: 'Marks saved.',
});

export const results = respond((ctx, req) => exams.getResults(ctx, p(req).examId), { message: 'Results retrieved.' });
export const studentResult = respond((ctx, req) => exams.getStudentResult(ctx, p(req).examId, p(req).studentId), {
  message: 'Result retrieved.',
});
