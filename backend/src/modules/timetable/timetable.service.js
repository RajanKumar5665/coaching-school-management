import { withAllBranches, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { describeGroup, describeTeachingSlot, groupBranchId } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import {
  assertGroupInScope,
  ensureAllocation,
  findOwnTeacherId,
  findTeacherBrief,
  resolveClassScope,
} from '../teacher/teacher.service.js';
import { timetableRepository as repo } from './timetable.repository.js';

export const DAY_NAMES = Object.freeze([
  '',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]);

const notFound = () => new AppError('Timetable period not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const stale = () =>
  new AppError('This period changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'timetable_entry',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const groupOf = ({ sectionId, batchId }) => ({ sectionId: sectionId ?? null, batchId: batchId ?? null });

/** ISO weekday (1 = Monday ... 7 = Sunday) of an India calendar date. */
export const isoWeekday = (date) => {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
};

/** Academic managers see every class; others see the classes they teach (or every class with student rights). */
const assertCanView = async (ctx, group) => {
  if (ctx.permissions.includes(P.INSTITUTE_MANAGE_ACADEMICS)) return;
  assertGroupInScope(await resolveClassScope(ctx), group);
};

/** The weekly timetable of a section (school) or schedule of a batch (coaching). */
export const getGroupTimetable = (ctx, rawGroup) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(rawGroup);
    await assertCanView(ctx, group);
    const { label } = await describeGroup(ctx.instituteId, group);
    return { ...group, label, entries: await repo.listForGroup(ctx.instituteId, group) };
  });

/** The signed-in teacher's own periods for the week, and which of them are today. */
export const getMyTimetable = (ctx) =>
  withTenantContext(ctx, async () => {
    const teacherId = await findOwnTeacherId(ctx);
    const today = isoWeekday(todayInIndia());
    const entries = teacherId ? await repo.listForTeacher(ctx.instituteId, teacherId) : [];
    return { teacherId, today, entries };
  });

/** Today's periods of the signed-in teacher (dashboard). Inside a transaction. */
export const listMyPeriodsToday = async (ctx) => {
  const teacherId = await findOwnTeacherId(ctx);
  return teacherId ? repo.listForTeacher(ctx.instituteId, teacherId, isoWeekday(todayInIndia())) : [];
};

const describeConflict = (conflict, values, slotLabel) => {
  const when = `${DAY_NAMES[values.dayOfWeek]} ${conflict.startsAt}–${conflict.endsAt}`;
  if (conflict.kind === 'GROUP') return `${slotLabel} already has a period on ${when}.`;
  if (conflict.kind === 'TEACHER') return `This teacher already teaches another class on ${when}.`;
  return `Room ${values.room} is already booked on ${when}.`;
};

/**
 * Checks and saves one period (create or update): the subject must belong to the class or course, the
 * teacher must be active, and the class, the teacher (in any branch) and the room must be free at that time.
 * Assigning a teacher also gives them the subject in that class (faculty allocation).
 */
const savePeriod = async (ctx, values, existing = null) => {
  const group = groupOf(values);
  const { label } = await describeTeachingSlot(ctx.instituteId, values.subjectId, group);
  if (values.teacherId) {
    const teacher = await findTeacherBrief(ctx, values.teacherId);
    if (!teacher) throw invalid('Teacher not found.');
    if (teacher.status === 'INACTIVE') throw invalid(`${teacher.fullName} is inactive.`);
  }
  await repo.lock(ctx.instituteId);
  const branchId = await groupBranchId(ctx.instituteId, group);
  const conflicts = await withAllBranches(() =>
    repo.conflicts(ctx.instituteId, {
      ...group,
      excludeId: existing?.id ?? null,
      teacherId: values.teacherId ?? null,
      room: values.room ?? null,
      branchId,
      dayOfWeek: values.dayOfWeek,
      startsAt: values.startsAt,
      endsAt: values.endsAt,
    }),
  );
  if (conflicts.length) {
    throw new AppError(describeConflict(conflicts[0], values, label), {
      statusCode: 409,
      code: ERROR_CODES.SCHEDULE_CONFLICT,
      details: conflicts.map(({ kind, startsAt, endsAt }) => ({ kind, startsAt, endsAt })),
    });
  }
  const saved = existing
    ? await repo.update(ctx.instituteId, existing.id, values.version, values)
    : await repo.insert(ctx.instituteId, values, `user:${ctx.userId}`);
  if (!saved) throw stale();
  if (values.teacherId) {
    await ensureAllocation(ctx, values.teacherId, { subjectId: values.subjectId, ...group });
  }
  return saved.id;
};

export const createPeriod = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const id = await savePeriod(ctx, payload);
    await audit(ctx, 'TIMETABLE_PERIOD_CREATED', id, {
      ...groupOf(payload),
      dayOfWeek: payload.dayOfWeek,
      startsAt: payload.startsAt,
      endsAt: payload.endsAt,
      subjectId: payload.subjectId,
      teacherId: payload.teacherId ?? null,
    });
    return repo.findById(ctx.instituteId, id);
  });

export const updatePeriod = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const existing = await repo.findById(ctx.instituteId, id);
    if (!existing) throw notFound();
    const values = {
      sectionId: existing.sectionId,
      batchId: existing.batchId,
      dayOfWeek: existing.dayOfWeek,
      startsAt: existing.startsAt,
      endsAt: existing.endsAt,
      subjectId: existing.subjectId,
      teacherId: existing.teacherId,
      room: existing.room,
      ...changes,
      version,
    };
    if (values.endsAt <= values.startsAt) throw invalid('The period must end after it starts.');
    await savePeriod(ctx, values, existing);
    await audit(ctx, 'TIMETABLE_PERIOD_UPDATED', id, { fields: Object.keys(changes) });
    return repo.findById(ctx.instituteId, id);
  });

export const deletePeriod = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    const existing = await repo.findById(ctx.instituteId, id);
    if (!existing) throw notFound();
    if (!(await repo.remove(ctx.instituteId, id, version))) throw stale();
    await audit(ctx, 'TIMETABLE_PERIOD_DELETED', id, {
      sectionId: existing.sectionId,
      batchId: existing.batchId,
      dayOfWeek: existing.dayOfWeek,
      startsAt: existing.startsAt,
    });
    return { id };
  });
