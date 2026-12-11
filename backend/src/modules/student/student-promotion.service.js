import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { assertLiveReferences, describeGroup, describeSection } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { studentPromotionRepository as repo } from './student-promotion.repository.js';
import { findVisibleStudent, listActiveStudentsInGroup } from './student.service.js';

const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });

const audit = (ctx, action, resourceId, metadata) =>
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

const ACTIONS = Object.freeze({ PROMOTE: 'PROMOTED', DETAIN: 'DETAINED', GRADUATE: 'GRADUATED' });

/**
 * Year-end promotion of one section (schools). Each listed student is promoted to the target section, detained
 * in a section of the same class, or graduated (becomes an alumnus). Students move to the new session, their
 * roll numbers are cleared, and every decision is recorded in the promotion history. A student leaves a
 * session only once, and the whole batch is one transaction: one invalid student rejects everything.
 */
export const promoteSection = (ctx, { fromSectionId, toSessionId, toSectionId, detainSectionId, students }) =>
  withTenantContext(ctx, async () => {
    const from = await describeSection(ctx.instituteId, fromSectionId);
    const wants = (action) => students.some((s) => s.action === action);
    if (wants('PROMOTE') || wants('DETAIN')) {
      if (!toSessionId) throw invalid('Choose the session the students move to.');
      await assertLiveReferences(ctx.instituteId, { academicSessionId: toSessionId });
    }
    let promoteTo = null;
    if (wants('PROMOTE')) {
      if (!toSectionId) throw invalid('Choose the section promoted students move to.');
      promoteTo = await describeSection(ctx.instituteId, toSectionId);
      if (promoteTo.standardId === from.standardId) {
        throw invalid(`Promoted students must move out of ${from.standardName}. Use "Detain" to keep them in it.`);
      }
    }
    let detainTo = null;
    if (wants('DETAIN')) {
      detainTo = await describeSection(ctx.instituteId, detainSectionId ?? fromSectionId);
      if (detainTo.standardId !== from.standardId) {
        throw invalid(`Detained students stay in ${from.standardName}; choose one of its sections.`);
      }
    }

    const ids = students.map((s) => s.studentId);
    const members = await listActiveStudentsInGroup(ctx, { sectionId: fromSectionId }, ids);
    if (members.length !== ids.length) throw invalid(`Every student must be an active student of ${from.label}.`);
    const placements = new Map((await repo.placements(ctx.instituteId, ids)).map((p) => [p.id, p]));
    if (
      toSessionId &&
      students.some((s) => s.action !== 'GRADUATE' && placements.get(s.studentId).sessionId === toSessionId)
    ) {
      throw invalid('Some students are already in that session. Choose the next session.');
    }

    const counts = { promoted: 0, detained: 0, graduated: 0 };
    for (const { studentId, action } of students) {
      const current = placements.get(studentId);
      const target = action === 'PROMOTE' ? promoteTo : action === 'DETAIN' ? detainTo : null;
      // The unique index (student, from session) refuses a second promotion out of the same session.
      await repo.insert(ctx.instituteId, {
        studentId,
        action: ACTIONS[action],
        fromSessionId: current.sessionId,
        fromStandardId: current.standardId,
        fromSectionId: current.sectionId,
        toSessionId: target ? toSessionId : null,
        toStandardId: target?.standardId ?? null,
        toSectionId: target?.id ?? null,
        createdBy: `user:${ctx.userId}`,
      });
      if (target) {
        await repo.movePlacement(ctx.instituteId, studentId, {
          sessionId: toSessionId,
          standardId: target.standardId,
          sectionId: target.id,
        });
      } else {
        await repo.graduate(ctx.instituteId, studentId);
      }
      counts[ACTIONS[action].toLowerCase()] += 1;
    }
    await audit(ctx, 'STUDENTS_PROMOTED', null, {
      fromSectionId,
      toSessionId: toSessionId ?? null,
      toSectionId: promoteTo?.id ?? null,
      detainSectionId: detainTo?.id ?? null,
      ...counts,
    });
    return { from: from.label, ...counts };
  });

export const listPromotionHistory = (ctx, { sessionId }) =>
  withTenantContext(ctx, () => repo.history(ctx.instituteId, { sessionId }));

export const getStudentPromotions = (ctx, studentId) =>
  withTenantContext(ctx, async () => {
    await findVisibleStudent(ctx, studentId);
    return repo.history(ctx.instituteId, { studentId });
  });

/** Gives the active students of a section or batch roll numbers 1..n (by name or admission order). */
export const assignRollNumbers = (ctx, { sectionId, batchId, order }) =>
  withTenantContext(ctx, async () => {
    const group = { sectionId: sectionId ?? null, batchId: batchId ?? null };
    const { label } = await describeGroup(ctx.instituteId, group);
    const rows = await repo.assignRollNumbers(ctx.instituteId, group, order);
    await audit(ctx, 'ROLL_NUMBERS_ASSIGNED', null, { ...group, order, students: rows.length });
    return { label, assigned: rows.length };
  });
