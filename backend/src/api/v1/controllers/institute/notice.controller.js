import * as notices from '../../../../modules/notice/notice.service.js';
import { respond } from './context.js';

const p = (req) => req.validated?.params ?? req.params;

export const list = respond((ctx, req) => notices.listNotices(ctx, req.query), { message: 'Notices retrieved.' });
export const create = respond((ctx, req) => notices.createNotice(ctx, req.body), {
  status: 201,
  message: 'Notice posted.',
});
export const update = respond((ctx, req) => notices.updateNotice(ctx, p(req).noticeId, req.body), {
  message: 'Notice updated.',
});
export const archive = respond((ctx, req) => notices.archiveNotice(ctx, p(req).noticeId, req.body), {
  message: 'Notice archived.',
});
