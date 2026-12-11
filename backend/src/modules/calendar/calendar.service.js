import { withAllBranches, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, MODULES, MODULE_STATES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { addDays, todayInIndia } from '../../shared/utils/date.util.js';
import { assertLiveReferences, groupBranchId } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { hasAllBranches } from '../branch/branch.service.js';
import { calendarRepository as repo } from './calendar.repository.js';

const notFound = () => new AppError('Calendar event not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('This event changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'calendar_event',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

/**
 * Institute-wide events (no branch) need access to every branch. The write runs with the branch scope lifted
 * so an owner who has selected one branch can still add a holiday for all of them; a branch event stays
 * subject to the caller's scope (the branch policy refuses other branches).
 */
const writeScoped = (ctx, branchId, fn) => {
  if (branchId) return fn();
  if (!hasAllBranches(ctx.permissions)) {
    throw new AppError('Only members with access to every branch can add events for all branches.', {
      statusCode: 403,
      code: ERROR_CODES.BRANCH_ACCESS_DENIED,
    });
  }
  return withAllBranches(fn);
};

const assertBranchVisible = (ctx, branchId) => {
  if (branchId && !ctx.branches?.some((b) => b.id === branchId)) {
    throw new AppError('Branch not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
};

/** Events overlapping [from, to] in the caller's branches (and institute-wide ones). Every member may read. */
export const listEvents = (ctx, { from, to, kind }) =>
  withTenantContext(ctx, () => repo.list(ctx.instituteId, { from, to, kind }));

/** Next events from today (dashboard). Inside a transaction. */
export const listUpcomingEvents = (ctx, days = 30) => {
  const today = todayInIndia();
  return repo.list(ctx.instituteId, { from: today, to: addDays(today, days) });
};

export const createEvent = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    assertBranchVisible(ctx, payload.branchId);
    await assertLiveReferences(ctx.instituteId, { academicSessionId: payload.academicSessionId });
    const { id } = await writeScoped(ctx, payload.branchId, () =>
      repo.insert(ctx.instituteId, payload, `user:${ctx.userId}`),
    );
    await audit(ctx, 'CALENDAR_EVENT_CREATED', id, {
      kind: payload.kind,
      startsOn: payload.startsOn,
      endsOn: payload.endsOn,
      branchId: payload.branchId ?? null,
    });
    return repo.findById(ctx.instituteId, id);
  });

export const updateEvent = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const existing = await repo.findById(ctx.instituteId, id);
    if (!existing) throw notFound();
    const values = { ...existing, ...changes };
    if (values.endsOn < values.startsOn) {
      throw new AppError('The event must end on or after its start date.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    assertBranchVisible(ctx, values.branchId);
    await assertLiveReferences(ctx.instituteId, { academicSessionId: values.academicSessionId });
    // Changing an institute-wide event (or making one) needs every branch, like creating it.
    const saved = await writeScoped(ctx, existing.branchId && values.branchId, () =>
      repo.update(ctx.instituteId, id, version, values),
    );
    if (!saved) throw stale();
    await audit(ctx, 'CALENDAR_EVENT_UPDATED', id, { fields: Object.keys(changes) });
    return repo.findById(ctx.instituteId, id);
  });

export const archiveEvent = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    const existing = await repo.findById(ctx.instituteId, id);
    if (!existing) throw notFound();
    const archived = await writeScoped(ctx, existing.branchId, () => repo.archive(ctx.instituteId, id, version));
    if (!archived) throw stale();
    await audit(ctx, 'CALENDAR_EVENT_ARCHIVED', id, { title: existing.title });
    return { id };
  });

/**
 * Throws when `date` is a holiday or vacation for the class or batch's branch. Attendance calls this inside its
 * transaction before marking.
 */
export const assertSchoolDay = async (ctx, date, group) => {
  // With the timetable module off, nobody can see or remove holidays, so they must not block attendance.
  if (ctx.modules?.[MODULES.TIMETABLE] !== MODULE_STATES.ENABLED) return;
  const closure = await repo.findClosure(ctx.instituteId, date, await groupBranchId(ctx.instituteId, group));
  if (closure) {
    throw new AppError(`${date} is a ${closure.kind.toLowerCase()} (${closure.title}). Attendance is not taken.`, {
      statusCode: 409,
      code: ERROR_CODES.HOLIDAY,
    });
  }
};
