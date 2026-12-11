import * as teachers from '../../../../modules/teacher/teacher.service.js';
import { respond } from './context.js';

export const create = respond((ctx, req) => teachers.createTeacher(ctx, req.body), {
  status: 201,
  message: 'Teacher created.',
});
export const list = respond((ctx, req) => teachers.listTeachers(ctx, req.query), { message: 'Teachers retrieved.' });
export const get = respond((ctx, req) => teachers.getTeacher(ctx, req.params.teacherId), {
  message: 'Teacher retrieved.',
});
export const update = respond((ctx, req) => teachers.updateTeacher(ctx, req.params.teacherId, req.body), {
  message: 'Teacher updated.',
});
export const setPermissions = respond(
  (ctx, req) => teachers.setTeacherPermissions(ctx, req.params.teacherId, req.body),
  { message: 'Permissions updated.' },
);
export const addAllocation = respond((ctx, req) => teachers.addAllocation(ctx, req.params.teacherId, req.body), {
  status: 201,
  message: 'Allocation added.',
});
export const removeAllocation = respond(
  (ctx, req) => teachers.removeAllocation(ctx, req.params.teacherId, req.params.allocationId),
  { message: 'Allocation removed.' },
);
export const requestLeave = respond((ctx, req) => teachers.requestOwnLeave(ctx, req.body), {
  status: 201,
  message: 'Leave requested.',
});
export const myLeaves = respond((ctx, req) => teachers.listOwnLeaves(ctx, req.query), { message: 'Leaves retrieved.' });
export const listLeaves = respond((ctx, req) => teachers.listLeaves(ctx, req.query), { message: 'Leaves retrieved.' });
export const decideLeave = respond((ctx, req) => teachers.decideLeave(ctx, req.params.leaveId, req.body), {
  message: 'Leave decided.',
});
export const recordSalary = respond((ctx, req) => teachers.recordSalary(ctx, req.params.teacherId, req.body), {
  status: 201,
  message: 'Salary recorded.',
});
export const listSalaries = respond((ctx, req) => teachers.listSalaries(ctx, req.params.teacherId), {
  message: 'Salaries retrieved.',
});
