import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { TEACHER_GRANTABLE_PERMISSIONS, TEACHER_STATUS } from './teacher.constants.js';

const isoDate = isoDateOnlySchema;
const mobile = Joi.string()
  .trim()
  .pattern(/^[6-9]\d{9}$/);
const version = Joi.number().integer().min(1).required();
const permissions = Joi.array()
  .items(Joi.string().valid(...TEACHER_GRANTABLE_PERMISSIONS))
  .unique()
  .max(20);

export const createTeacherSchema = Joi.object({
  fullName: Joi.string().trim().min(2).max(150).required(),
  email: Joi.string().trim().lowercase().email().max(254),
  phone: mobile,
  qualification: Joi.string().trim().max(200),
  specialization: Joi.string().trim().max(200),
  joiningDate: isoDate,
  departmentId: uuidSchema,
  designationId: uuidSchema,
  permissions: permissions.default([]),
}).or('email', 'phone');

export const updateTeacherSchema = Joi.object({
  qualification: Joi.string().trim().max(200).allow(null),
  specialization: Joi.string().trim().max(200).allow(null),
  joiningDate: isoDate.allow(null),
  departmentId: uuidSchema.allow(null),
  designationId: uuidSchema.allow(null),
  status: Joi.string().valid(...Object.values(TEACHER_STATUS)),
  version,
}).min(2);

export const listTeachersQuerySchema = paginationQuerySchema([
  'createdAt',
  'fullName',
  'employeeCode',
  'joiningDate',
]).keys({
  search: Joi.string().trim().max(100),
  status: Joi.string().valid(...Object.values(TEACHER_STATUS)),
  departmentId: uuidSchema,
});

export const teacherParamSchema = Joi.object({ teacherId: uuidSchema.required() });
export const allocationParamSchema = teacherParamSchema.keys({ allocationId: uuidSchema.required() });
export const leaveParamSchema = Joi.object({ leaveId: uuidSchema.required() });

export const permissionsSchema = Joi.object({ permissions: permissions.required() });

export const allocationSchema = Joi.object({
  subjectId: uuidSchema.required(),
  sectionId: uuidSchema,
  batchId: uuidSchema,
}).xor('sectionId', 'batchId');

export const createLeaveSchema = Joi.object({
  fromDate: isoDate.required(),
  toDate: isoDate.required(),
  reason: Joi.string().trim().min(3).max(1000).required(),
}).custom((value, helpers) =>
  value.toDate < value.fromDate ? helpers.message('toDate must not be before fromDate') : value,
);

export const listLeavesQuerySchema = paginationQuerySchema(['createdAt']).keys({
  status: Joi.string().valid('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'),
  teacherId: uuidSchema,
});

export const decideLeaveSchema = Joi.object({
  status: Joi.string().valid('APPROVED', 'REJECTED').required(),
  note: Joi.string().trim().max(1000),
  version,
});

// Departments and designations
const catalogName = Joi.string().trim().min(2).max(80);
export const departmentSchema = Joi.object({
  name: catalogName.required(),
  description: Joi.string().trim().max(300).allow(''),
});
export const updateDepartmentSchema = Joi.object({
  name: catalogName,
  description: Joi.string().trim().max(300).allow(''),
  version,
}).min(2);
export const designationSchema = Joi.object({ name: catalogName.required(), departmentId: uuidSchema.allow(null) });
export const updateDesignationSchema = Joi.object({
  name: catalogName,
  departmentId: uuidSchema.allow(null),
  version,
}).min(2);
export const catalogParamSchema = Joi.object({ id: uuidSchema.required() });
export const catalogArchiveSchema = Joi.object({ version });

export const salarySchema = Joi.object({
  salaryMonth: Joi.string()
    .pattern(/^\d{4}-(0[1-9]|1[0-2])$/)
    .required(),
  amountPaise: Joi.number().integer().min(1).max(100_000_000).required(),
  paidOn: isoDate,
  note: Joi.string().trim().max(500),
});
