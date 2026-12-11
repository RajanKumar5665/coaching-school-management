import * as timetable from '../../../../modules/timetable/timetable.service.js';
import { respond } from './context.js';

export const group = respond((ctx, req) => timetable.getGroupTimetable(ctx, req.query), {
  message: 'Timetable retrieved.',
});
export const mine = respond((ctx) => timetable.getMyTimetable(ctx), { message: 'Timetable retrieved.' });
export const create = respond((ctx, req) => timetable.createPeriod(ctx, req.body), {
  status: 201,
  message: 'Period added.',
});
export const update = respond((ctx, req) => timetable.updatePeriod(ctx, req.params.periodId, req.body), {
  message: 'Period updated.',
});
export const remove = respond((ctx, req) => timetable.deletePeriod(ctx, req.params.periodId, req.body), {
  message: 'Period removed.',
});
