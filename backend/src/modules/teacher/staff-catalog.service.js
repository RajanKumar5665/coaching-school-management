import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { staffCatalogRepository as repo } from './staff-catalog.repository.js';

// Departments and designations: institute-wide lists assigned on teacher profiles.

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('This record was changed by someone else. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const inUse = (message, details) =>
  new AppError(message, { statusCode: 409, code: ERROR_CODES.INVALID_STATE_TRANSITION, details });

const audit = (ctx, action, resourceType, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType,
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

/** Turns the unique-name index violation into a readable 409. */
const uniqueName = async (what, fn) => {
  try {
    return await fn();
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(`A ${what} with this name already exists.`, {
        statusCode: 409,
        code: ERROR_CODES.DUPLICATE_RESOURCE,
      });
    }
    throw err;
  }
};

/**
 * Checks a teacher's department/designation pair (call inside the tenant transaction). A designation that
 * belongs to a department may only be combined with that department.
 */
export const assertStaffPlacement = async (instituteId, { departmentId, designationId }) => {
  if (departmentId && !(await repo.findDepartment(instituteId, departmentId))) {
    throw invalid('The department does not exist.');
  }
  if (designationId) {
    const designation = await repo.findDesignation(instituteId, designationId);
    if (!designation) throw invalid('The designation does not exist.');
    if (designation.departmentId && departmentId && designation.departmentId !== departmentId) {
      throw invalid(`The designation "${designation.name}" belongs to another department.`);
    }
  }
};

// Departments ------------------------------------------------------------------

export const listDepartments = (ctx) => withTenantContext(ctx, () => repo.listDepartments(ctx.instituteId));

export const createDepartment = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const { id } = await uniqueName('department', () => repo.insertDepartment(ctx.instituteId, payload));
    await audit(ctx, 'DEPARTMENT_CREATED', 'department', id, { name: payload.name });
    return repo.findDepartment(ctx.instituteId, id);
  });

export const updateDepartment = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findDepartment(ctx.instituteId, id);
    if (!current) throw notFound('Department');
    const updated = await uniqueName('department', () =>
      repo.updateDepartment(ctx.instituteId, id, version, { ...current, ...changes }),
    );
    if (!updated) throw stale();
    await audit(ctx, 'DEPARTMENT_UPDATED', 'department', id, { fields: Object.keys(changes) });
    return repo.findDepartment(ctx.instituteId, id);
  });

export const archiveDepartment = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    if (!(await repo.findDepartment(ctx.instituteId, id))) throw notFound('Department');
    const usage = await repo.departmentUsage(ctx.instituteId, id);
    if (usage.teachers || usage.designations) {
      throw inUse(
        `This department is still used by ${usage.teachers} teacher(s) and ${usage.designations} designation(s). Move them first.`,
        usage,
      );
    }
    if (!(await repo.archiveDepartment(ctx.instituteId, id, version))) throw stale();
    await audit(ctx, 'DEPARTMENT_ARCHIVED', 'department', id);
    return { id };
  });

// Designations -----------------------------------------------------------------

export const listDesignations = (ctx) => withTenantContext(ctx, () => repo.listDesignations(ctx.instituteId));

const assertDepartment = async (ctx, departmentId) => {
  if (departmentId && !(await repo.findDepartment(ctx.instituteId, departmentId))) {
    throw invalid('The department does not exist.');
  }
};

export const createDesignation = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    await assertDepartment(ctx, payload.departmentId);
    const { id } = await uniqueName('designation', () => repo.insertDesignation(ctx.instituteId, payload));
    await audit(ctx, 'DESIGNATION_CREATED', 'designation', id, { name: payload.name });
    return repo.findDesignation(ctx.instituteId, id);
  });

export const updateDesignation = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findDesignation(ctx.instituteId, id);
    if (!current) throw notFound('Designation');
    await assertDepartment(ctx, changes.departmentId);
    const updated = await uniqueName('designation', () =>
      repo.updateDesignation(ctx.instituteId, id, version, { ...current, ...changes }),
    );
    if (!updated) throw stale();
    await audit(ctx, 'DESIGNATION_UPDATED', 'designation', id, { fields: Object.keys(changes) });
    return repo.findDesignation(ctx.instituteId, id);
  });

export const archiveDesignation = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    if (!(await repo.findDesignation(ctx.instituteId, id))) throw notFound('Designation');
    const usage = await repo.designationUsage(ctx.instituteId, id);
    if (usage.teachers) {
      throw inUse(`This designation is still held by ${usage.teachers} teacher(s). Change them first.`, usage);
    }
    if (!(await repo.archiveDesignation(ctx.instituteId, id, version))) throw stale();
    await audit(ctx, 'DESIGNATION_ARCHIVED', 'designation', id);
    return { id };
  });
