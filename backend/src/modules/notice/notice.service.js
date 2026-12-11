import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { teacherRepository } from '../teacher/teacher.repository.js';
import { noticeRepository as repo } from './notice.repository.js';

/**
 * Notice board for students (Phase 9).
 *
 * - `institute:manage_notifications` (owner, principal, branch admin) and academic managers post to every
 *   student, a branch, or any class, section, course or batch in their branches, and change any notice.
 * - `academic:send_class_announcements` (grantable to teachers) posts to a section or batch the teacher
 *   teaches or is class teacher of, and changes only their own notices.
 * - A notice to every branch needs access to all branches (the database refuses it otherwise too).
 * - Audience and target never change (database guard); archive and post again instead. Nothing is deleted.
 */

const MAX_SCHEDULE_DAYS = 60;

const notFound = () => new AppError('Notice not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const forbidden = (message) => new AppError(message, { statusCode: 403, code: ERROR_CODES.FORBIDDEN });
const stale = () =>
  new AppError('This notice changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'notice',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const isManager = (ctx) =>
  ctx.permissions.includes(P.INSTITUTE_MANAGE_NOTIFICATIONS) || ctx.permissions.includes(P.INSTITUTE_MANAGE_ACADEMICS);

const TARGET_KEY = { STANDARD: 'standardId', SECTION: 'sectionId', COURSE: 'courseId', BATCH: 'batchId' };

/** Who may address this audience; returns the branch the notice belongs to. */
const resolveTarget = async (ctx, { audience, targetId, branchId }) => {
  if (audience === 'ALL') {
    if (!isManager(ctx)) throw forbidden('Only staff who manage notifications can post to every student.');
    if (branchId == null) {
      if (!ctx.allBranches)
        throw forbidden('Choose one of your branches; a notice to every branch needs all branches.');
      return { branchId: null };
    }
    if (!ctx.branches?.some((b) => b.id === branchId)) throw invalid('Choose one of your branches.');
    return { branchId };
  }
  const target = await repo.targetBranch(ctx.instituteId, audience, targetId);
  if (!target) throw invalid('That class, section, course or batch does not exist.');
  if (!isManager(ctx)) {
    if (!['SECTION', 'BATCH'].includes(audience)) {
      throw forbidden('Teachers post notices to a section or batch they teach.');
    }
    const groups = await teacherRepository.allocatedGroupsForMember(ctx.instituteId, ctx.memberId);
    const ids = audience === 'SECTION' ? groups.sectionIds : groups.batchIds;
    if (!ids.includes(targetId)) {
      throw new AppError('You are not allocated to this class or batch.', {
        statusCode: 403,
        code: ERROR_CODES.OUT_OF_SCOPE,
      });
    }
  }
  return { branchId: target.branchId, [TARGET_KEY[audience]]: targetId };
};

const assertDates = ({ publishAt, expiresOn }) => {
  const now = Date.now();
  if (publishAt && new Date(publishAt).getTime() > now + MAX_SCHEDULE_DAYS * 86_400_000) {
    throw invalid(`A notice can be scheduled at most ${MAX_SCHEDULE_DAYS} days ahead.`);
  }
  const startDay =
    publishAt && new Date(publishAt).getTime() > now
      ? new Date(new Date(publishAt).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)
      : todayInIndia();
  if (expiresOn && expiresOn < startDay) throw invalid('The notice must not expire before it is published.');
};

const loadEditable = async (ctx, id) => {
  const notice = await repo.findById(ctx.instituteId, id);
  if (!notice) throw notFound();
  if (!isManager(ctx) && notice.createdByMemberId !== ctx.memberId) {
    throw forbidden('You can change only the notices you posted.');
  }
  if (notice.status !== 'PUBLISHED') {
    throw new AppError('An archived notice cannot change.', { statusCode: 409, code: ERROR_CODES.IMMUTABLE_RECORD });
  }
  return notice;
};

const withActions = (ctx, notice) => ({
  ...notice,
  canEdit: notice.status === 'PUBLISHED' && (isManager(ctx) || notice.createdByMemberId === ctx.memberId),
});

export const listNotices = (ctx, query) =>
  withTenantContext(ctx, async () => {
    const page = await repo.paginate(ctx.instituteId, query, {
      createdByMemberId: query.mine ? ctx.memberId : null,
    });
    return { ...page, items: page.items.map((n) => withActions(ctx, n)) };
  });

export const createNotice = (ctx, { audience, targetId, branchId = null, title, body, pinned, publishAt, expiresOn }) =>
  withTenantContext(ctx, async () => {
    assertDates({ publishAt, expiresOn });
    const target = await resolveTarget(ctx, { audience, targetId, branchId });
    const { id } = await repo.insert(ctx.instituteId, {
      ...target,
      audience,
      title,
      body,
      pinned,
      publishAt: publishAt ? new Date(publishAt).toISOString() : null,
      expiresOn: expiresOn ?? null,
      createdByMemberId: ctx.memberId,
      createdBy: `user:${ctx.userId}`,
    });
    await audit(ctx, 'NOTICE_POSTED', id, { audience, targetId: targetId ?? null, branchId: target.branchId });
    return withActions(ctx, await repo.findById(ctx.instituteId, id));
  });

export const updateNotice = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const notice = await loadEditable(ctx, id);
    if (Object.hasOwn(changes, 'expiresOn')) {
      assertDates({ publishAt: notice.publishAt, expiresOn: changes.expiresOn });
    }
    if (!(await repo.update(ctx.instituteId, id, version, changes, Object.hasOwn(changes, 'expiresOn')))) {
      throw stale();
    }
    await audit(ctx, 'NOTICE_UPDATED', id, { fields: Object.keys(changes) });
    return withActions(ctx, await repo.findById(ctx.instituteId, id));
  });

export const archiveNotice = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    await loadEditable(ctx, id);
    if (!(await repo.archive(ctx.instituteId, id, version))) throw stale();
    await audit(ctx, 'NOTICE_ARCHIVED', id, {});
    return withActions(ctx, await repo.findById(ctx.instituteId, id));
  });

/** Notices the student sees now (inside the caller's transaction). */
export const noticesForStudent = (ctx, student, options) =>
  repo
    .forStudent(ctx.instituteId, student, options)
    .then((rows) =>
      rows.map(
        ({
          createdByMemberId: _m,
          branchId: _b,
          standardId: _s,
          sectionId: _x,
          courseId: _c,
          batchId: _y,
          version: _v,
          ...n
        }) => n,
      ),
    );
