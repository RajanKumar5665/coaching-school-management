import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { describeGroup, describeTeachingSlot } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { assertSchoolDay } from '../calendar/calendar.service.js';
import { findVisibleStudent, listActiveStudentsInGroup } from '../student/student.service.js';
import { assertGroupInScope, assertTeachesInGroup, resolveClassScope } from '../teacher/teacher.service.js';
import { attendanceRepository } from './attendance.repository.js';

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

const groupOf = ({ sectionId, batchId }) => ({ sectionId: sectionId ?? null, batchId: batchId ?? null });

export const ATTENDANCE_MODES = Object.freeze(['DAILY', 'SUBJECT']);

/** The institute's attendance mode (DAILY until changed). Inside the caller's transaction. */
const readSettings = async (ctx) => {
  const row = await attendanceRepository.getSettings(ctx.instituteId);
  return row ?? { mode: 'DAILY', version: 1, updatedAt: null };
};

/**
 * Resolves the slot of a mark: daily mode refuses a subject; subject-wise mode needs a subject of the
 * class or batch. With `forMarking`, a teacher without full scope must teach that subject there (or be the
 * section's class teacher). Returns the group label and the subject (or null).
 */
const resolveSlot = async (ctx, group, subjectId, scope, { forMarking = false } = {}) => {
  const { mode } = await readSettings(ctx);
  if (mode === 'DAILY') {
    if (subjectId) {
      throw new AppError('Attendance is taken once a day here; a subject cannot be chosen.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    return { mode, group: await describeGroup(ctx.instituteId, group), subject: null };
  }
  if (!subjectId) {
    throw new AppError('Attendance is taken subject-wise here. Choose a subject.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }
  const { label, subject } = await describeTeachingSlot(ctx.instituteId, subjectId, group);
  if (forMarking && !scope.full) await assertTeachesInGroup(ctx, subjectId, group);
  return { mode, group: { ...group, label }, subject: { id: subject.id, name: subject.name } };
};

export const getAttendanceSettings = (ctx) => withTenantContext(ctx, () => readSettings(ctx));

/** Switching mode keeps earlier marks as they were taken; new marks follow the new mode. */
export const updateAttendanceSettings = (ctx, { mode, version }) =>
  withTenantContext(ctx, async () => {
    const current = await attendanceRepository.getSettings(ctx.instituteId);
    const input = { mode, version, updatedBy: `user:${ctx.userId}` };
    const saved = current
      ? await attendanceRepository.updateSettings(ctx.instituteId, input)
      : version === 1
        ? await attendanceRepository.insertSettings(ctx.instituteId, input)
        : null;
    if (!saved) {
      throw new AppError('The attendance settings were changed by someone else. Reload and try again.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    await audit(ctx, 'ATTENDANCE_SETTINGS_UPDATED', 'student_attendance_settings', null, {
      from: current?.mode ?? 'DAILY',
      to: mode,
    });
    return saved;
  });

/** Subjects the caller may take attendance for in a class or batch (subject-wise mode). */
export const listGroupSubjects = (ctx, rawGroup) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(rawGroup);
    const scope = await resolveClassScope(ctx);
    assertGroupInScope(scope, group);
    await describeGroup(ctx.instituteId, group);
    return attendanceRepository.subjectsForGroup({
      instituteId: ctx.instituteId,
      ...group,
      memberId: scope.full ? null : ctx.memberId,
    });
  });

/**
 * Marks (or re-marks) a day's attendance for one section or batch.
 * Rules: no future dates; staff with full class scope may mark any past day; allocated teachers
 * mark today only and use correction requests for earlier days.
 */
export const markAttendance = async (ctx, { date, entries, subjectId = null, ...rawGroup }) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(rawGroup);
    const today = todayInIndia();
    if (date > today) {
      throw new AppError('Attendance cannot be marked for a future date.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    const scope = await resolveClassScope(ctx);
    assertGroupInScope(scope, group);
    if (!scope.full && date !== today) {
      throw new AppError('Teachers can mark only today. Raise a correction request for earlier days.', {
        statusCode: 403,
        code: ERROR_CODES.OUT_OF_SCOPE,
      });
    }
    await resolveSlot(ctx, group, subjectId, scope, { forMarking: true });
    // Holidays and vacations in the academic calendar (for this branch or every branch) have no attendance.
    await assertSchoolDay(ctx, date, group);

    const ids = entries.map((e) => e.studentId);
    const members = await listActiveStudentsInGroup(ctx, group, ids);
    if (members.length !== ids.length) {
      throw new AppError('Every student must be an active member of this class or batch.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }

    const rows = await attendanceRepository.upsertMarks({
      instituteId: ctx.instituteId,
      date,
      ...group,
      subjectId,
      markedBy: ctx.memberId,
      entries: entries.map((e) => ({ student_id: e.studentId, status: e.status, remarks: e.remarks ?? null })),
    });
    const summary = rows.reduce((acc, r) => ({ ...acc, [r.status.toLowerCase()]: acc[r.status.toLowerCase()] + 1 }), {
      present: 0,
      absent: 0,
      late: 0,
    });
    const created = rows.filter((r) => r.inserted).length;
    await audit(ctx, 'STUDENT_ATTENDANCE_MARKED', 'student_attendance', null, {
      date,
      ...group,
      subjectId,
      created,
      updated: rows.length - created,
      ...summary,
    });
    return { date, ...group, subjectId, created, updated: rows.length - created, ...summary };
  });

export const getRoster = async (ctx, { date, subjectId = null, ...rawGroup }) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(rawGroup);
    const scope = await resolveClassScope(ctx);
    assertGroupInScope(scope, group);
    const slot = await resolveSlot(ctx, group, subjectId, scope);
    const students = await attendanceRepository.roster({ instituteId: ctx.instituteId, date, ...group, subjectId });
    return { date, mode: slot.mode, group: slot.group, subject: slot.subject, students };
  });

export const getStudentHistory = async (ctx, studentId, { from, to }) =>
  withTenantContext(ctx, async () => {
    await findVisibleStudent(ctx, studentId);
    return attendanceRepository.studentHistory({ instituteId: ctx.instituteId, studentId, from, to });
  });

export const getMonthlyReport = async (ctx, { month, subjectId = null, ...rawGroup }) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(rawGroup);
    const scope = await resolveClassScope(ctx);
    assertGroupInScope(scope, group);
    const slot = await resolveSlot(ctx, group, subjectId, scope);
    const rows = await attendanceRepository.monthlyReport({
      instituteId: ctx.instituteId,
      monthStart: `${month}-01`,
      ...group,
      subjectId,
    });
    return { month, mode: slot.mode, group: slot.group, subject: slot.subject, students: rows };
  });

// Corrections --------------------------------------------------------------

export const requestCorrection = async (ctx, { attendanceId, requestedStatus, reason }) =>
  withTenantContext(ctx, async () => {
    const record = await attendanceRepository.findById(ctx.instituteId, attendanceId);
    if (!record) {
      throw new AppError('Attendance record not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    }
    assertGroupInScope(await resolveClassScope(ctx), record);
    if (record.status === requestedStatus) {
      throw new AppError('Requested status matches the current status.', {
        statusCode: 409,
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    }
    const correction = await attendanceRepository.createCorrection({
      instituteId: ctx.instituteId,
      attendanceId,
      requestedStatus,
      reason,
      requestedBy: ctx.memberId,
    });
    await audit(ctx, 'ATTENDANCE_CORRECTION_REQUESTED', 'student_attendance_correction', correction.id, {
      attendanceId,
      from: record.status,
      to: requestedStatus,
    });
    return correction;
  });

export const listCorrections = async (ctx, query) =>
  withTenantContext(ctx, () => {
    const canDecide = ctx.permissions.includes(PERMISSIONS.INSTITUTE_MANAGE_STUDENTS);
    return attendanceRepository.paginateCorrections(ctx.instituteId, {
      ...query,
      requestedBy: canDecide ? null : ctx.memberId,
    });
  });

/** Approval applies the requested status to the attendance row in the same transaction. */
export const decideCorrection = async (ctx, correctionId, { status, note, version }) =>
  withTenantContext(ctx, async () => {
    const correction = await attendanceRepository.lockCorrection(ctx.instituteId, correctionId);
    if (!correction) {
      throw new AppError('Correction request not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    }
    const decided = await attendanceRepository.decideCorrection({
      instituteId: ctx.instituteId,
      correctionId,
      status,
      note,
      decidedBy: ctx.memberId,
      version,
    });
    if (!decided) {
      throw new AppError('This correction was already decided or changed.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    if (status === 'APPROVED') {
      await attendanceRepository.setStatus(
        ctx.instituteId,
        correction.attendanceId,
        correction.requestedStatus,
        ctx.memberId,
      );
    }
    await audit(ctx, `ATTENDANCE_CORRECTION_${status}`, 'student_attendance_correction', correctionId, {
      attendanceId: correction.attendanceId,
      requestedStatus: correction.requestedStatus,
    });
    return decided;
  });

/** Dashboard summary for today within the caller's class scope (inside the caller's tenant transaction). */
export const summarizeAttendanceToday = async (ctx) => ({
  date: todayInIndia(),
  ...(await attendanceRepository.daySummary({
    instituteId: ctx.instituteId,
    date: todayInIndia(),
    scope: await resolveClassScope(ctx),
  })),
});

/** GET /attendance/groups: what the caller can mark (full scope: all groups; teachers: allocated only). */
export const listMarkableGroups = async (ctx) =>
  withTenantContext(ctx, async () => {
    const rows = await attendanceRepository.listMarkableGroups({
      instituteId: ctx.instituteId,
      scope: await resolveClassScope(ctx),
    });
    return rows.map(({ kind, id, name }) => (kind === 'SECTION' ? { sectionId: id, name } : { batchId: id, name }));
  });
