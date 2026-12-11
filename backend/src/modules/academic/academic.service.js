import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { ACADEMIC_FILTERS, ACADEMIC_LABELS } from './academic.constants.js';
import {
  academicRepositories,
  clearCurrentSession,
  findBatchWithCourse,
  findGroupBranchId,
  findLiveIds,
  findSectionWithStandard,
} from './academic.repository.js';

const TABLE_BY_KEY = Object.freeze({
  sessionId: 'academic_sessions',
  academicSessionId: 'academic_sessions',
  standardId: 'standards',
  sectionId: 'sections',
  courseId: 'courses',
  batchId: 'batches',
  subjectId: 'subjects',
  classTeacherId: 'teachers',
});

const notFound = (what = 'Resource') =>
  new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

const audit = (ctx, action, entity, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: ACADEMIC_LABELS[entity],
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

/**
 * Validates that every referenced academic id exists in this institute and is not soft-deleted.
 * Composite FKs already block cross-institute ids; this also rejects archived ones with a clear message.
 * Call inside the tenant transaction.
 */
export const assertLiveReferences = async (instituteId, refs) => {
  for (const [key, value] of Object.entries(refs)) {
    if (!value || !TABLE_BY_KEY[key]) {
      continue;
    }
    const ids = Array.isArray(value) ? [...new Set(value)] : [value];
    const live = await findLiveIds(TABLE_BY_KEY[key], instituteId, ids);
    if (live.size !== ids.length) {
      throw new AppError(`Referenced ${key} does not exist in this institute.`, {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
  }
};

/** Resolves a section or batch to a display label; throws 404 when missing. Call inside a transaction. */
export const describeGroup = async (instituteId, { sectionId, batchId }) => {
  if (sectionId) {
    const s = await findSectionWithStandard(instituteId, sectionId);
    if (!s) throw notFound('Section');
    return { sectionId, label: `${s.standard_name} – ${s.name}` };
  }
  const b = await findBatchWithCourse(instituteId, batchId);
  if (!b) throw notFound('Batch');
  return { batchId, label: `${b.course_name} – ${b.name}` };
};

const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });

/**
 * A subject can be taught in a section or batch when it belongs to that class (standard) or course, or to
 * neither (an institute-wide subject). Returns { subject, label, branchId }. Call inside a transaction.
 */
export const describeTeachingSlot = async (instituteId, subjectId, { sectionId, batchId }) => {
  const subject = await academicRepositories.subjects.findById(subjectId, instituteId);
  if (!subject) throw notFound('Subject');
  if (sectionId) {
    const section = await findSectionWithStandard(instituteId, sectionId);
    if (!section) throw notFound('Section');
    if (subject.courseId || (subject.standardId && subject.standardId !== section.standard_id)) {
      throw invalid(`${subject.name} is not a subject of ${section.standard_name}.`);
    }
    return { subject, label: `${section.standard_name} – ${section.name}` };
  }
  const batch = await findBatchWithCourse(instituteId, batchId);
  if (!batch) throw notFound('Batch');
  if (subject.standardId || (subject.courseId && subject.courseId !== batch.course_id)) {
    throw invalid(`${subject.name} is not a subject of ${batch.course_name}.`);
  }
  return { subject, label: `${batch.course_name} – ${batch.name}` };
};

/** A section with its class, or 404. Call inside a transaction. */
export const describeSection = async (instituteId, sectionId) => {
  const s = await findSectionWithStandard(instituteId, sectionId);
  if (!s) throw notFound('Section');
  return {
    id: s.id,
    name: s.name,
    standardId: s.standard_id,
    standardName: s.standard_name,
    displayOrder: s.display_order,
    label: `${s.standard_name} – ${s.name}`,
  };
};

/** Branch of a section or batch. Call inside a transaction. */
export const groupBranchId = (instituteId, group) => findGroupBranchId(instituteId, group);

export const listEntities = async (ctx, entity, query) =>
  withTenantContext(ctx, async () => {
    const filters = Object.fromEntries((ACADEMIC_FILTERS[entity] || []).map((key) => [key, query[key]]));
    return academicRepositories[entity].paginate(ctx.instituteId, { ...query, filters });
  });

export const createEntity = async (ctx, entity, payload) =>
  withTenantContext(ctx, async () => {
    await assertLiveReferences(ctx.instituteId, {
      standardId: payload.standardId,
      courseId: payload.courseId,
      classTeacherId: payload.classTeacherId,
    });
    if (entity === 'sessions' && payload.isCurrent) {
      await clearCurrentSession(ctx.instituteId);
    }
    const created = await academicRepositories[entity].create(ctx.instituteId, payload);
    await audit(ctx, `${ACADEMIC_LABELS[entity].toUpperCase()}_CREATED`, entity, created.id, { name: created.name });
    return created;
  });

export const updateEntity = async (ctx, entity, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const repo = academicRepositories[entity];
    const existing = await repo.findById(id, ctx.instituteId);
    if (!existing) throw notFound();
    await assertLiveReferences(ctx.instituteId, { classTeacherId: changes.classTeacherId });
    if (entity === 'sessions' && changes.isCurrent) {
      await clearCurrentSession(ctx.instituteId, id);
    }
    const updated = await repo.updateById(id, ctx.instituteId, changes, version);
    await audit(ctx, `${ACADEMIC_LABELS[entity].toUpperCase()}_UPDATED`, entity, id, { fields: Object.keys(changes) });
    return updated;
  });

export const archiveEntity = async (ctx, entity, id, { version }) =>
  withTenantContext(ctx, async () => {
    const repo = academicRepositories[entity];
    const existing = await repo.findById(id, ctx.instituteId);
    if (!existing) throw notFound();
    const archived = await repo.softDeleteById(id, ctx.instituteId, version);
    await audit(ctx, `${ACADEMIC_LABELS[entity].toUpperCase()}_ARCHIVED`, entity, id, { name: existing.name });
    return archived;
  });
