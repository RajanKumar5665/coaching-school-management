import * as attendance from '../../../../modules/attendance/attendance.service.js';
import { respond } from './context.js';

export const mark = respond((ctx, req) => attendance.markAttendance(ctx, req.body), { message: 'Attendance saved.' });
export const roster = respond((ctx, req) => attendance.getRoster(ctx, req.query), { message: 'Roster retrieved.' });
export const report = respond((ctx, req) => attendance.getMonthlyReport(ctx, req.query), {
  message: 'Report retrieved.',
});
export const history = respond((ctx, req) => attendance.getStudentHistory(ctx, req.params.studentId, req.query), {
  message: 'History retrieved.',
});
export const requestCorrection = respond((ctx, req) => attendance.requestCorrection(ctx, req.body), {
  status: 201,
  message: 'Correction requested.',
});
export const listCorrections = respond((ctx, req) => attendance.listCorrections(ctx, req.query), {
  message: 'Corrections retrieved.',
});
export const decideCorrection = respond(
  (ctx, req) => attendance.decideCorrection(ctx, req.params.correctionId, req.body),
  { message: 'Correction decided.' },
);
export const groups = respond((ctx) => attendance.listMarkableGroups(ctx), { message: 'Groups retrieved.' });

export const settings = respond((ctx) => attendance.getAttendanceSettings(ctx), {
  message: 'Attendance settings retrieved.',
});
export const updateSettings = respond((ctx, req) => attendance.updateAttendanceSettings(ctx, req.body), {
  message: 'Attendance settings saved.',
});
export const subjects = respond((ctx, req) => attendance.listGroupSubjects(ctx, req.query), {
  message: 'Subjects retrieved.',
});
