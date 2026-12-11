import * as calendar from '../../../../modules/calendar/calendar.service.js';
import { respond } from './context.js';

export const list = respond((ctx, req) => calendar.listEvents(ctx, req.query), { message: 'Events retrieved.' });
export const create = respond((ctx, req) => calendar.createEvent(ctx, req.body), {
  status: 201,
  message: 'Event added.',
});
export const update = respond((ctx, req) => calendar.updateEvent(ctx, req.params.eventId, req.body), {
  message: 'Event updated.',
});
export const archive = respond((ctx, req) => calendar.archiveEvent(ctx, req.params.eventId, req.body), {
  message: 'Event removed.',
});
