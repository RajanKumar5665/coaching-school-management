import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PLAN_LIMIT_METRICS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { checkPlanLimit, registerUsageCounter } from '../subscription/subscription.service.js';
import { resolveClassScope } from '../teacher/teacher.service.js';
import { STUDENT_STATUS } from './student.constants.js';
import { batchEnrollmentRepository } from './batch-enrollment.repository.js';
import { studentRepository } from './student.repository.js';

// Plan limits count real student records (active, not archived).
registerUsageCounter(PLAN_LIMIT_METRICS.STUDENTS, (instituteId) => studentRepository.countActive(instituteId));

const notFound = () => new AppError('Student not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('Student was modified concurrently. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'student',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const placementRefs = (p) => ({
  academicSessionId: p.academicSessionId,
  standardId: p.standardId,
  sectionId: p.sectionId,
  courseId: p.courseId,
  batchId: p.batchId,
});

/**
 * Creates a student inside the caller's open tenant transaction (used directly by admissions).
 * Enforces the plan's student limit under an advisory lock, so concurrent admissions cannot overshoot.
 */
export const createStudentRecord = async (ctx, { parents = [], ...payload }) => {
  await checkPlanLimit(ctx.instituteId, PLAN_LIMIT_METRICS.STUDENTS);
  await assertLiveReferences(ctx.instituteId, placementRefs(payload));
  const student = await studentRepository.create(ctx.instituteId, payload);
  for (const parent of parents) {
    const { id: parentId } = await studentRepository.upsertParent(ctx.instituteId, parent);
    await studentRepository.linkParent(ctx.instituteId, student.id, parentId, parent);
  }
  await audit(ctx, 'STUDENT_ADMITTED', student.id, { studentCode: student.studentCode });
  return student;
};

export const createStudent = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const student = await createStudentRecord(ctx, payload);
    return { ...student, parents: await studentRepository.listParents(ctx.instituteId, student.id) };
  });

export const listStudents = async (ctx, query) =>
  withTenantContext(ctx, async () => {
    const scope = await resolveClassScope(ctx);
    return studentRepository.paginate(ctx.instituteId, query, scope);
  });

/** Loads a student the caller may see (teachers: only within their allocated groups). Inside a transaction. */
export const findVisibleStudent = async (ctx, studentId) => {
  const student = await studentRepository.findById(ctx.instituteId, studentId);
  if (!student) throw notFound();
  const scope = await resolveClassScope(ctx);
  if (!scope.full && !scope.sectionIds.includes(student.sectionId) && !scope.batchIds.includes(student.batchId)) {
    const extra = await batchEnrollmentRepository.openBatchIds(ctx.instituteId, studentId);
    if (!extra.some((batchId) => scope.batchIds.includes(batchId))) throw notFound();
  }
  return student;
};

export const getStudent = async (ctx, studentId) =>
  withTenantContext(ctx, async () => {
    const student = await findVisibleStudent(ctx, studentId);
    return {
      ...student,
      parents: await studentRepository.listParents(ctx.instituteId, studentId),
      batchEnrollments: await batchEnrollmentRepository.listForStudent(ctx.instituteId, studentId),
    };
  });

export const updateStudent = async (ctx, studentId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const existing = await studentRepository.findById(ctx.instituteId, studentId);
    if (!existing) throw notFound();
    await assertLiveReferences(ctx.instituteId, placementRefs(changes));
    const updated = await studentRepository.update(ctx.instituteId, studentId, changes, version);
    if (!updated) throw stale();
    await audit(ctx, 'STUDENT_UPDATED', studentId, { fields: Object.keys(changes) });
    return updated;
  });

export const changeStudentStatus = async (ctx, studentId, { status, reason, version }) =>
  withTenantContext(ctx, async () => {
    const existing = await studentRepository.findById(ctx.instituteId, studentId);
    if (!existing) throw notFound();
    if (existing.status === status) {
      throw new AppError(`Student is already ${status}.`, {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    if (status === STUDENT_STATUS.ACTIVE) {
      await checkPlanLimit(ctx.instituteId, PLAN_LIMIT_METRICS.STUDENTS);
    }
    const updated = await studentRepository.update(
      ctx.instituteId,
      studentId,
      { status, statusReason: reason ?? null },
      version,
    );
    if (!updated) throw stale();
    await audit(ctx, `STUDENT_${status}`, studentId, { previous: existing.status, reason: reason ?? null });
    return updated;
  });

/** Active students of one section/batch (optionally restricted to ids). Inside a transaction. */
export const listActiveStudentsInGroup = (ctx, group, studentIds = null) =>
  studentRepository.listActiveInGroup(ctx.instituteId, group, studentIds);

/** Plain existence check for other modules (fees). Inside a transaction. */
export const requireStudent = async (ctx, studentId) => {
  const student = await studentRepository.findById(ctx.instituteId, studentId);
  if (!student) throw notFound();
  return student;
};

/** Dashboard count (inside the caller's tenant transaction). */
export const countVisibleStudents = async (ctx) =>
  studentRepository.countVisible(ctx.instituteId, await resolveClassScope(ctx));
