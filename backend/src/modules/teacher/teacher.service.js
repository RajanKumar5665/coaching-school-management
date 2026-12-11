import { withInstituteTransaction, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS, PLAN_LIMIT_METRICS, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { branchRepository } from '../branch/branch.repository.js';
import { INVITATION_PURPOSE } from '../invitation/invitation.constants.js';
import { createInvitation, notifyAccessGranted } from '../invitation/invitation.service.js';
import { checkPlanLimit } from '../subscription/subscription.service.js';
import {
  addInstituteMember,
  findOrCreateInstituteUser,
  mirrorLocalMembership,
  removeInstituteMember,
  setMemberCustomPermissions,
  setMemberStatus,
} from '../user/user.service.js';
import { TEACHER_STATUS } from './teacher.constants.js';
import { assertStaffPlacement } from './staff-catalog.service.js';
import { teacherRepository } from './teacher.repository.js';

const notFound = (what = 'Teacher') =>
  new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('This record changed or was already decided. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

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

const requireTeacher = async (ctx, teacherId) => {
  const teacher = await teacherRepository.findById(ctx.instituteId, teacherId);
  if (!teacher) throw notFound();
  return teacher;
};

/**
 * Whether the caller sees every class, or only the sections/batches they are allocated to teach.
 * Holders of INSTITUTE_MANAGE_STUDENTS or INSTITUTE_VIEW_STUDENTS get every class (of the branches in their
 * branch scope, which the database enforces). Call inside the tenant transaction.
 */
export const resolveClassScope = async (ctx) => {
  if (
    ctx.permissions.includes(PERMISSIONS.INSTITUTE_MANAGE_STUDENTS) ||
    ctx.permissions.includes(PERMISSIONS.INSTITUTE_VIEW_STUDENTS)
  ) {
    return { full: true, sectionIds: [], batchIds: [] };
  }
  const groups = await teacherRepository.allocatedGroupsForMember(ctx.instituteId, ctx.memberId);
  return { full: false, ...groups };
};

export const assertGroupInScope = (scope, { sectionId, batchId }) => {
  if (scope.full) return;
  const allowed = sectionId ? scope.sectionIds.includes(sectionId) : scope.batchIds.includes(batchId);
  if (!allowed) {
    throw new AppError('You are not allocated to this class or batch.', {
      statusCode: 403,
      code: ERROR_CODES.OUT_OF_SCOPE,
    });
  }
};

/** A caller may grant a teacher only permissions they hold themselves (e.g. a principal cannot grant fees). */
const assertGrantable = (ctx, permissions = []) => {
  if (permissions.some((p) => !ctx.permissions.includes(p))) {
    throw new AppError('You cannot grant a permission you do not hold.', {
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  }
};

const centralTx = (ctx, fn) =>
  withInstituteTransaction({ instituteId: ctx.instituteId, actor: `user:${ctx.userId}`, userId: ctx.userId }, fn);

/**
 * Staged across the central and tenant stores (they may be different databases):
 * 1. central: plan limit (central memberships, advisory lock), user, membership;
 * 2. tenant: mirror user + membership, teacher profile, audit;
 * 3. central: activation invitation or access notice (only after the tenant step committed).
 * If step 2 fails, step 1's membership is removed so the teacher can simply be created again.
 */
export const createTeacher = async (ctx, payload) => {
  assertGrantable(ctx, payload.permissions);
  if (payload.departmentId || payload.designationId) {
    await withTenantContext(ctx, () => assertStaffPlacement(ctx.instituteId, payload));
  }
  if (!ctx.writeBranchId) {
    throw new AppError('Select an active branch to add the teacher to.', {
      statusCode: 403,
      code: ERROR_CODES.BRANCH_ACCESS_DENIED,
    });
  }
  const central = await centralTx(ctx, async () => {
    await checkPlanLimit(ctx.instituteId, PLAN_LIMIT_METRICS.TEACHERS);
    const { user, needsActivation } = await findOrCreateInstituteUser({
      email: payload.email ?? null,
      phone: payload.phone ?? null,
      fullName: payload.fullName,
    });
    const member = await addInstituteMember({
      instituteId: ctx.instituteId,
      userId: user.id,
      roleCode: ROLES.TEACHER,
      customPermissions: payload.permissions,
    });
    return { user, member, needsActivation };
  });

  let teacher;
  try {
    teacher = await withTenantContext(ctx, async () => {
      await mirrorLocalMembership(central);
      // The teacher works in the branch the request was made for; more branches from "Users & access".
      await branchRepository.grantAccess(ctx.instituteId, central.member.id, [ctx.writeBranchId], `user:${ctx.userId}`);
      const created = await teacherRepository.create({
        instituteId: ctx.instituteId,
        memberId: central.member.id,
        ...payload,
      });
      await audit(ctx, 'TEACHER_CREATED', 'teacher', created.id, {
        employeeCode: created.employeeCode,
        grantedPermissions: payload.permissions,
        invited: central.needsActivation,
      });
      return teacherRepository.findById(ctx.instituteId, created.id);
    });
  } catch (err) {
    await centralTx(ctx, () => removeInstituteMember(ctx.instituteId, central.member.id));
    throw err;
  }

  await centralTx(ctx, () =>
    central.needsActivation
      ? createInvitation({
          instituteId: ctx.instituteId,
          userId: central.user.id,
          purpose: INVITATION_PURPOSE.STAFF,
          createdBy: `user:${ctx.userId}`,
        })
      : notifyAccessGranted({ instituteId: ctx.instituteId, userId: central.user.id }),
  );
  return teacher;
};

export const listTeachers = async (ctx, query) =>
  withTenantContext(ctx, () => teacherRepository.paginate(ctx.instituteId, query));

export const getTeacher = async (ctx, teacherId) =>
  withTenantContext(ctx, async () => {
    const teacher = await requireTeacher(ctx, teacherId);
    return { ...teacher, allocations: await teacherRepository.listAllocations(ctx.instituteId, teacherId) };
  });

/** Central membership status for a teacher status change (null when access does not change). */
const memberStatusFor = (from, to) => {
  if (!to || to === from) return null;
  if (to === TEACHER_STATUS.INACTIVE) return 'INACTIVE';
  if (from === TEACHER_STATUS.INACTIVE) return 'ACTIVE';
  return null;
};

/**
 * Profile changes are tenant-only. Activating/deactivating also changes the central membership (portal
 * access, plan limit), done first; if the tenant update then fails (e.g. stale version) it is reverted.
 */
export const updateTeacher = async (ctx, teacherId, { version, ...changes }) => {
  const teacher = await withTenantContext(ctx, async () => {
    const found = await requireTeacher(ctx, teacherId);
    if (changes.departmentId !== undefined || changes.designationId !== undefined) {
      await assertStaffPlacement(ctx.instituteId, {
        departmentId: changes.departmentId !== undefined ? changes.departmentId : found.departmentId,
        designationId: changes.designationId !== undefined ? changes.designationId : found.designationId,
      });
    }
    return found;
  });
  const nextMemberStatus = memberStatusFor(teacher.status, changes.status);
  if (nextMemberStatus) {
    await centralTx(ctx, async () => {
      if (nextMemberStatus === 'ACTIVE') await checkPlanLimit(ctx.instituteId, PLAN_LIMIT_METRICS.TEACHERS);
      await setMemberStatus(ctx.instituteId, teacher.memberId, nextMemberStatus);
    });
  }
  try {
    return await withTenantContext(ctx, async () => {
      const updated = await teacherRepository.update(ctx.instituteId, teacherId, changes, version);
      if (!updated) throw stale();
      if (nextMemberStatus) await setMemberStatus(ctx.instituteId, teacher.memberId, nextMemberStatus);
      await audit(ctx, 'TEACHER_UPDATED', 'teacher', teacherId, { fields: Object.keys(changes) });
      return teacherRepository.findById(ctx.instituteId, teacherId);
    });
  } catch (err) {
    if (nextMemberStatus) {
      await centralTx(ctx, () => setMemberStatus(ctx.instituteId, teacher.memberId, teacher.memberStatus));
    }
    throw err;
  }
};

/** Central permissions are authoritative; the tenant mirror and audit follow (reverted centrally on failure). */
export const setTeacherPermissions = async (ctx, teacherId, { permissions }) => {
  const teacher = await withTenantContext(ctx, () => requireTeacher(ctx, teacherId));
  // Only changed permissions must be held by the caller (they may keep ones the owner granted).
  const previous = teacher.customPermissions ?? [];
  assertGrantable(ctx, [
    ...permissions.filter((p) => !previous.includes(p)),
    ...previous.filter((p) => !permissions.includes(p)),
  ]);
  await centralTx(ctx, () => setMemberCustomPermissions(ctx.instituteId, teacher.memberId, permissions));
  try {
    return await withTenantContext(ctx, async () => {
      await setMemberCustomPermissions(ctx.instituteId, teacher.memberId, permissions);
      await audit(ctx, 'TEACHER_PERMISSIONS_CHANGED', 'teacher', teacherId, {
        previous: teacher.customPermissions,
        next: permissions,
      });
      return teacherRepository.findById(ctx.instituteId, teacherId);
    });
  } catch (err) {
    await centralTx(ctx, () =>
      setMemberCustomPermissions(ctx.instituteId, teacher.memberId, teacher.customPermissions),
    );
    throw err;
  }
};

export const addAllocation = async (ctx, teacherId, payload) =>
  withTenantContext(ctx, async () => {
    await requireTeacher(ctx, teacherId);
    await assertLiveReferences(ctx.instituteId, payload);
    const allocation = await teacherRepository.createAllocation({
      instituteId: ctx.instituteId,
      teacherId,
      ...payload,
    });
    await audit(ctx, 'TEACHER_ALLOCATION_ADDED', 'faculty_allocation', allocation.id, payload);
    return allocation;
  });

/**
 * The timetable gives a teacher a subject in a class: make sure the matching allocation exists, so the
 * teacher's class scope (attendance, students) follows the timetable. Inside the tenant transaction.
 */
export const ensureAllocation = async (ctx, teacherId, { subjectId, sectionId = null, batchId = null }) => {
  const created = await teacherRepository.ensureAllocation({
    instituteId: ctx.instituteId,
    teacherId,
    subjectId,
    sectionId,
    batchId,
  });
  if (created) {
    await audit(ctx, 'TEACHER_ALLOCATION_ADDED', 'faculty_allocation', created.id, {
      teacherId,
      subjectId,
      sectionId,
      batchId,
      source: 'timetable',
    });
  }
};

/**
 * Throws 403 unless the caller teaches the subject in the section or batch (allocation), or is the class
 * teacher of the section. Used for homework. Inside the tenant transaction.
 */
export const assertTeachesInGroup = async (ctx, subjectId, group) => {
  if (!(await teacherRepository.teachesInGroup(ctx.instituteId, ctx.memberId, subjectId, group))) {
    throw new AppError('You do not teach this subject in this class or batch.', {
      statusCode: 403,
      code: ERROR_CODES.OUT_OF_SCOPE,
    });
  }
};

/** The caller's own teacher profile id, or null when they are not a teacher. Inside the tenant transaction. */
export const findOwnTeacherId = async (ctx) =>
  (await teacherRepository.findByMemberId(ctx.instituteId, ctx.memberId))?.id ?? null;

/** Teacher status and name, for other modules (timetable). Inside the tenant transaction. */
export const findTeacherBrief = async (ctx, teacherId) => {
  const teacher = await teacherRepository.findById(ctx.instituteId, teacherId);
  return teacher && { id: teacher.id, status: teacher.status, fullName: teacher.fullName, memberId: teacher.memberId };
};

export const removeAllocation = async (ctx, teacherId, allocationId) =>
  withTenantContext(ctx, async () => {
    const removed = await teacherRepository.deleteAllocation(ctx.instituteId, teacherId, allocationId);
    if (!removed) throw notFound('Allocation');
    await audit(ctx, 'TEACHER_ALLOCATION_REMOVED', 'faculty_allocation', allocationId, { teacherId });
    return { id: allocationId };
  });

// Leaves --------------------------------------------------------------------

export const requestOwnLeave = async (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const teacher = await teacherRepository.findByMemberId(ctx.instituteId, ctx.memberId);
    if (!teacher) {
      throw new AppError('Only teachers can request leave.', { statusCode: 403, code: ERROR_CODES.FORBIDDEN });
    }
    const leave = await teacherRepository.createLeave({
      instituteId: ctx.instituteId,
      teacherId: teacher.id,
      ...payload,
    });
    await audit(ctx, 'TEACHER_LEAVE_REQUESTED', 'teacher_leave', leave.id, {
      fromDate: leave.fromDate,
      toDate: leave.toDate,
    });
    return leave;
  });

export const listOwnLeaves = async (ctx, query) =>
  withTenantContext(ctx, async () => {
    const teacher = await teacherRepository.findByMemberId(ctx.instituteId, ctx.memberId);
    if (!teacher) throw notFound();
    return teacherRepository.paginateLeaves(ctx.instituteId, { ...query, teacherId: teacher.id });
  });

export const listLeaves = async (ctx, query) =>
  withTenantContext(ctx, () => teacherRepository.paginateLeaves(ctx.instituteId, query));

export const decideLeave = async (ctx, leaveId, { status, note, version }) =>
  withTenantContext(ctx, async () => {
    const decided = await teacherRepository.decideLeave({
      instituteId: ctx.instituteId,
      leaveId,
      status,
      note,
      decidedBy: ctx.memberId,
      version,
    });
    if (!decided) throw stale();
    await audit(ctx, `TEACHER_LEAVE_${status}`, 'teacher_leave', leaveId, { note: note ?? null });
    return decided;
  });

// Salaries ------------------------------------------------------------------

export const recordSalary = async (ctx, teacherId, payload) =>
  withTenantContext(ctx, async () => {
    await requireTeacher(ctx, teacherId);
    const salary = await teacherRepository.createSalary({
      instituteId: ctx.instituteId,
      teacherId,
      ...payload,
      salaryMonth: `${payload.salaryMonth}-01`,
      recordedBy: ctx.memberId,
    });
    await audit(ctx, 'TEACHER_SALARY_RECORDED', 'teacher_salary', salary.id, {
      salaryMonth: payload.salaryMonth,
      amountPaise: payload.amountPaise,
    });
    return salary;
  });

export const listSalaries = async (ctx, teacherId) =>
  withTenantContext(ctx, async () => {
    await requireTeacher(ctx, teacherId);
    return teacherRepository.listSalaries(ctx.instituteId, teacherId);
  });

/** Dashboard counts (inside the caller's tenant transaction). */
export const summarizeTeachers = async (ctx) => {
  const counts = await teacherRepository.countByStatus(ctx.instituteId);
  return {
    active: counts.active,
    onLeave: counts.on_leave,
    pendingLeaves: await teacherRepository.countPendingLeaves(ctx.instituteId),
  };
};
