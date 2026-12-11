import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { batchEnrollmentRepository as repo } from './batch-enrollment.repository.js';
import { studentRepository } from './student.repository.js';

// Extra batches of a coaching student (multi-batch enrollment). The main batch stays on the student
// record; an enrollment adds the student to another batch's rosters, attendance and homework until ended.

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'batch_enrollment',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const requireStudent = async (ctx, studentId) => {
  const student = await studentRepository.findById(ctx.instituteId, studentId);
  if (!student) throw notFound('Student');
  return student;
};

/** Inside the caller's transaction (student detail). */
export const listEnrollmentsInTx = (ctx, studentId) => repo.listForStudent(ctx.instituteId, studentId);

export const listEnrollments = (ctx, studentId) =>
  withTenantContext(ctx, async () => {
    await requireStudent(ctx, studentId);
    return repo.listForStudent(ctx.instituteId, studentId);
  });

export const enrollInBatch = (ctx, studentId, { batchId, enrolledOn = todayInIndia() }) =>
  withTenantContext(ctx, async () => {
    const student = await requireStudent(ctx, studentId);
    if (student.status !== 'ACTIVE') throw invalid('Only active students can be enrolled in a batch.');
    if (enrolledOn > todayInIndia()) throw invalid('The enrollment date cannot be in the future.');
    await assertLiveReferences(ctx.instituteId, { batchId });
    if (student.batchId === batchId) throw invalid('This is already the student’s main batch.');
    let created;
    try {
      created = await repo.insert(ctx.instituteId, { studentId, batchId, enrolledOn, createdBy: `user:${ctx.userId}` });
    } catch (err) {
      if (err.code === '23505') {
        throw new AppError('The student is already enrolled in this batch.', {
          statusCode: 409,
          code: ERROR_CODES.DUPLICATE_RESOURCE,
        });
      }
      throw err;
    }
    await audit(ctx, 'BATCH_ENROLLED', created.id, { studentId, batchId, enrolledOn });
    return repo.findById(ctx.instituteId, studentId, created.id);
  });

export const endEnrollment = (ctx, studentId, enrollmentId, { version, endedOn = todayInIndia() }) =>
  withTenantContext(ctx, async () => {
    const enrollment = await repo.findById(ctx.instituteId, studentId, enrollmentId);
    if (!enrollment) throw notFound('Enrollment');
    if (enrollment.endedOn) {
      throw new AppError('This enrollment has already ended.', {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    if (endedOn > todayInIndia()) throw invalid('The end date cannot be in the future.');
    if (endedOn < enrollment.enrolledOn) throw invalid('The end date cannot be before the enrollment date.');
    if (!(await repo.end(ctx.instituteId, enrollmentId, version, endedOn))) {
      throw new AppError('This enrollment was changed by someone else. Reload and try again.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    await audit(ctx, 'BATCH_ENROLLMENT_ENDED', enrollmentId, { studentId, batchId: enrollment.batchId, endedOn });
    return repo.findById(ctx.instituteId, studentId, enrollmentId);
  });

/** Open extra batches of a student (scope checks; inside the caller's transaction). */
export const openExtraBatchIds = (ctx, studentId) => repo.openBatchIds(ctx.instituteId, studentId);
