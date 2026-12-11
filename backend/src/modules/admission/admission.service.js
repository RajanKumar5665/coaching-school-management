import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { createStudentRecord } from '../student/student.service.js';
import { admissionRepository } from './admission.repository.js';

const notFound = () => new AppError('Admission request not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const alreadyDecided = () =>
  new AppError('This admission request was already decided or changed. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'admission_request',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

export const createAdmission = async (ctx, payload, { source = 'MANUAL' } = {}) =>
  withTenantContext(ctx, async () => {
    await assertLiveReferences(ctx.instituteId, {
      standardId: payload.standardId,
      courseId: payload.courseId,
      batchId: payload.batchId,
    });
    const request = await admissionRepository.create(ctx.instituteId, { ...payload, source });
    await audit(ctx, 'ADMISSION_REQUEST_CREATED', request.id, { source });
    return request;
  });

export const listAdmissions = async (ctx, query) =>
  withTenantContext(ctx, () => admissionRepository.paginate(ctx.instituteId, query));

/**
 * Approves atomically: locks the request, creates the student (plan limit enforced), then marks the
 * request APPROVED with compare-and-set. Concurrent approvals of one request create one student.
 */
export const approveAdmission = async (ctx, admissionId, { version, note, ...placement }) =>
  withTenantContext(ctx, async () => {
    const request = await admissionRepository.lockById(ctx.instituteId, admissionId);
    if (!request) throw notFound();
    if (request.status !== 'PENDING' || request.version !== version) throw alreadyDecided();

    const student = await createStudentRecord(ctx, {
      fullName: request.fullName,
      gender: request.gender,
      dateOfBirth: request.dateOfBirth ?? undefined,
      email: request.email ?? undefined,
      phone: request.phone ?? undefined,
      address: request.address ?? undefined,
      standardId: placement.standardId ?? request.standardId ?? undefined,
      courseId: placement.courseId ?? request.courseId ?? undefined,
      batchId: placement.batchId ?? request.batchId ?? undefined,
      sectionId: placement.sectionId,
      academicSessionId: placement.academicSessionId,
      rollNumber: placement.rollNumber,
      parents:
        request.guardianName && request.guardianPhone
          ? [{ fullName: request.guardianName, phone: request.guardianPhone, relation: 'GUARDIAN', isPrimary: true }]
          : [],
    });

    const decided = await admissionRepository.decide(ctx.instituteId, admissionId, {
      status: 'APPROVED',
      note,
      decidedBy: ctx.memberId,
      studentId: student.id,
      version,
    });
    if (!decided) throw alreadyDecided();
    await audit(ctx, 'ADMISSION_APPROVED', admissionId, { studentId: student.id, studentCode: student.studentCode });
    return { admission: decided, student };
  });

export const rejectAdmission = async (ctx, admissionId, { version, note }) =>
  withTenantContext(ctx, async () => {
    const decided = await admissionRepository.decide(ctx.instituteId, admissionId, {
      status: 'REJECTED',
      note,
      decidedBy: ctx.memberId,
      version,
    });
    if (!decided) throw alreadyDecided();
    await audit(ctx, 'ADMISSION_REJECTED', admissionId, { note });
    return decided;
  });

/** Dashboard count (inside the caller's tenant transaction). */
export const countPendingAdmissions = (ctx) => admissionRepository.countPending(ctx.instituteId);
