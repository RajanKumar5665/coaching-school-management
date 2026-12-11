import * as catalog from '../../../../modules/teacher/staff-catalog.service.js';
import { respond } from './context.js';

const id = (req) => req.params.id;

export const listDepartments = respond((ctx) => catalog.listDepartments(ctx), { message: 'Departments retrieved.' });
export const createDepartment = respond((ctx, req) => catalog.createDepartment(ctx, req.body), {
  status: 201,
  message: 'Department created.',
});
export const updateDepartment = respond((ctx, req) => catalog.updateDepartment(ctx, id(req), req.body), {
  message: 'Department updated.',
});
export const archiveDepartment = respond((ctx, req) => catalog.archiveDepartment(ctx, id(req), req.body), {
  message: 'Department removed.',
});
export const listDesignations = respond((ctx) => catalog.listDesignations(ctx), { message: 'Designations retrieved.' });
export const createDesignation = respond((ctx, req) => catalog.createDesignation(ctx, req.body), {
  status: 201,
  message: 'Designation created.',
});
export const updateDesignation = respond((ctx, req) => catalog.updateDesignation(ctx, id(req), req.body), {
  message: 'Designation updated.',
});
export const archiveDesignation = respond((ctx, req) => catalog.archiveDesignation(ctx, id(req), req.body), {
  message: 'Designation removed.',
});
