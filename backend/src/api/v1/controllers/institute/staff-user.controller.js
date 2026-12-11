import {
  createStaffUser,
  listStaffUsers,
  setStaffAccess,
  setStaffStatus,
} from '../../../../modules/user/staff-user.service.js';
import { respond } from './context.js';

export const list = respond((ctx) => listStaffUsers(ctx), { message: 'Users retrieved.' });
export const create = respond((ctx, req) => createStaffUser(ctx, req.body), { status: 201, message: 'User added.' });
export const setAccess = respond((ctx, req) => setStaffAccess(ctx, req.params.memberId, req.body), {
  message: 'Access updated.',
});
export const setStatus = respond((ctx, req) => setStaffStatus(ctx, req.params.memberId, req.body), {
  message: 'Status updated.',
});
