import Joi from 'joi';

import { isoDateOnlySchema, paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { GENDERS } from '../student/student.constants.js';
import { placementShape } from '../student/student.validation.js';

const isoDate = isoDateOnlySchema;
const mobile = Joi.string()
  .trim()
  .pattern(/^[6-9]\d{9}$/);
const version = Joi.number().integer().min(1).required();

export const createAdmissionSchema = Joi.object({
  fullName: Joi.string().trim().min(1).max(150).required(),
  gender: Joi.string().valid(...GENDERS),
  dateOfBirth: isoDate,
  email: Joi.string().trim().lowercase().email().max(254),
  phone: mobile,
  guardianName: Joi.string().trim().max(150),
  guardianPhone: mobile,
  address: Joi.string().trim().max(500),
  standardId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
})
  .or('phone', 'email', 'guardianPhone')
  .oxor('standardId', 'courseId')
  .with('batchId', 'courseId');

export const listAdmissionsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  status: Joi.string().valid('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'),
});

export const admissionParamSchema = Joi.object({ admissionId: uuidSchema.required() });

// Approval may finalise the placement chosen by staff (section/batch were not known at enquiry time).
export const approveAdmissionSchema = Joi.object({ ...placementShape, note: Joi.string().trim().max(1000), version })
  .with('sectionId', 'standardId')
  .with('batchId', 'courseId');

export const rejectAdmissionSchema = Joi.object({ note: Joi.string().trim().min(3).max(1000).required(), version });
