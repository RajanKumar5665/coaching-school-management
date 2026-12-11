import * as staff from '../../../../modules/staff-attendance/staff-attendance.service.js';
import { respond } from './context.js';

export const getSettings = respond((ctx) => staff.getSettings(ctx), { message: 'Attendance settings retrieved.' });
export const updateSettings = respond((ctx, req) => staff.updateSettings(ctx, req.body), {
  message: 'Attendance settings saved.',
});
export const challenge = respond((ctx, req) => staff.issueChallenge(ctx, req.body), {
  status: 201,
  message: 'Challenge issued.',
});
export const today = respond((ctx) => staff.getMyToday(ctx), { message: 'Today retrieved.' });
export const checkIn = respond((ctx, req) => staff.checkIn(ctx, req.body, req.upload), {
  status: 201,
  message: 'Checked in.',
});
export const checkOut = respond((ctx, req) => staff.checkOut(ctx, req.body, req.upload), { message: 'Checked out.' });
export const myHistory = respond((ctx, req) => staff.listMyAttendance(ctx, req.query), {
  message: 'Attendance retrieved.',
});
export const records = respond((ctx, req) => staff.listRecords(ctx, req.query), { message: 'Records retrieved.' });
export const record = respond((ctx, req) => staff.getRecord(ctx, req.params.recordId), {
  message: 'Record retrieved.',
});
export const evidence = respond((ctx, req) => staff.getEvidence(ctx, req.params.recordId), {
  message: 'Evidence links created.',
});
export const summary = respond((ctx, req) => staff.getSummary(ctx, req.query), { message: 'Summary retrieved.' });
export const requestCorrection = respond((ctx, req) => staff.requestCorrection(ctx, req.body), {
  status: 201,
  message: 'Correction requested.',
});
export const listCorrections = respond((ctx, req) => staff.listCorrections(ctx, req.query), {
  message: 'Correction requests retrieved.',
});
export const decideCorrection = respond((ctx, req) => staff.decideCorrection(ctx, req.params.correctionId, req.body), {
  message: 'Correction decided.',
});
