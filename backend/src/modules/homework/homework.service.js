import { withTenantContext } from '../../database/transaction.js';
import {
  buildStorageKey,
  createDownloadUrl,
  deleteObject,
  putObject,
} from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { describeTeachingSlot } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { batchIdsOf, requireOwnStudent } from '../student-portal/own-student.js';
import { assertGroupInScope, assertTeachesInGroup, resolveClassScope } from '../teacher/teacher.service.js';
import { homeworkRepository as repo } from './homework.repository.js';

export const HOMEWORK_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_HOMEWORK_ATTACHMENTS = 10;
export const MAX_SUBMISSION_FILES = 5;

const notFound = (what = 'Homework') =>
  new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const conflict = (message, code = ERROR_CODES.INVALID_STATE_TRANSITION) =>
  new AppError(message, { statusCode: 409, code });
const stale = () =>
  conflict('This record changed since you loaded it. Reload and try again.', ERROR_CODES.STALE_RESOURCE);

const audit = (ctx, action, resourceId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'homework',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const groupOf = (h) => ({ sectionId: h.sectionId ?? null, batchId: h.batchId ?? null });
const isManager = (ctx) => ctx.permissions.includes(P.INSTITUTE_MANAGE_ACADEMICS);

/** Viewing: academic managers see all homework; others see the classes in their scope. */
const assertCanView = async (ctx, homework) => {
  if (isManager(ctx)) return;
  assertGroupInScope(await resolveClassScope(ctx), groupOf(homework));
};

/** Setting, editing and reviewing: academic managers, or a teacher of that subject in that class. */
const assertCanManage = async (ctx, subjectId, group) => {
  if (isManager(ctx)) return;
  await assertTeachesInGroup(ctx, subjectId, group);
};

const loadVisible = async (ctx, id) => {
  const homework = await repo.findById(ctx.instituteId, id);
  if (!homework) throw notFound();
  await assertCanView(ctx, homework);
  return homework;
};

const loadManaged = async (ctx, id) => {
  const homework = await repo.findById(ctx.instituteId, id);
  if (!homework) throw notFound();
  await assertCanManage(ctx, homework.subjectId, groupOf(homework));
  return homework;
};

const assertFuture = (dueAt) => {
  if (new Date(dueAt).getTime() <= Date.now()) throw invalid('The deadline must be in the future.');
};

// Homework ----------------------------------------------------------------------

export const listHomework = (ctx, query) =>
  withTenantContext(ctx, async () => {
    const scope = isManager(ctx) ? null : await resolveClassScope(ctx);
    const createdByMemberId = query.mine ? ctx.memberId : null;
    return repo.paginate(ctx.instituteId, { ...query, createdByMemberId }, scope?.full ? null : scope);
  });

export const getHomework = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const homework = await loadVisible(ctx, id);
    return { ...homework, attachments: await repo.listFiles(ctx.instituteId, id) };
  });

export const createHomework = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    const group = groupOf(payload);
    const { label, subject } = await describeTeachingSlot(ctx.instituteId, payload.subjectId, group);
    await assertCanManage(ctx, payload.subjectId, group);
    assertFuture(payload.dueAt);
    const { id } = await repo.insert(ctx.instituteId, payload, {
      memberId: ctx.memberId,
      createdBy: `user:${ctx.userId}`,
      assignedOn: todayInIndia(),
    });
    await audit(ctx, 'HOMEWORK_CREATED', id, {
      ...group,
      subjectId: payload.subjectId,
      kind: payload.kind,
      dueAt: payload.dueAt,
    });
    logger.info('Homework set', { instituteId: ctx.instituteId, homeworkId: id, group: label, subject: subject.name });
    return { ...(await repo.findById(ctx.instituteId, id)), attachments: [] };
  });

export const updateHomework = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const homework = await loadManaged(ctx, id);
    await repo.lock(ctx.instituteId, id);
    // A new deadline must lie ahead; resending the current one is fine.
    if (changes.dueAt && new Date(changes.dueAt).getTime() !== new Date(homework.dueAt).getTime()) {
      assertFuture(changes.dueAt);
    }
    const next = {
      kind: homework.kind,
      title: homework.title,
      instructions: homework.instructions,
      dueAt: homework.dueAt,
      maxMarks: homework.maxMarks,
      allowLate: homework.allowLate,
      status: homework.status,
      ...changes,
    };
    next.instructions = next.instructions || null;
    if (changes.maxMarks !== undefined) {
      const { marks } = await repo.highestMarks(ctx.instituteId, id);
      if (marks !== null && (next.maxMarks === null || marks > next.maxMarks)) {
        throw conflict(`Marks up to ${marks} are already given; the maximum cannot be lower.`);
      }
    }
    if (!(await repo.update(ctx.instituteId, id, version, next))) throw stale();
    await audit(ctx, 'HOMEWORK_UPDATED', id, { fields: Object.keys(changes) });
    return getHomeworkInTx(ctx, id);
  });

const getHomeworkInTx = async (ctx, id) => ({
  ...(await repo.findById(ctx.instituteId, id)),
  attachments: await repo.listFiles(ctx.instituteId, id),
});

/** Soft delete: submissions and files stay for the record. */
export const archiveHomework = (ctx, id, { version }) =>
  withTenantContext(ctx, async () => {
    const homework = await loadManaged(ctx, id);
    if (!(await repo.archive(ctx.instituteId, id, version))) throw stale();
    await audit(ctx, 'HOMEWORK_ARCHIVED', id, { title: homework.title, submitted: homework.submittedCount });
    return { id, archived: true };
  });

// Files -------------------------------------------------------------------------

// Keeps the uploader's file name for downloads, without path or control characters.
const fileNameFor = (upload) =>
  [...(upload.originalName || '')]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .trim()
    .slice(0, 200) || `attachment.${upload.extension}`;

/**
 * Stores the bytes, then the metadata row in the tenant transaction. If the transaction does not commit, the
 * object is removed again (best effort) so storage keeps no orphan.
 */
const storeFile = async (ctx, upload, inTx) => {
  const storageKey = buildStorageKey({ instituteId: ctx.instituteId, area: 'homework', extension: upload.extension });
  let stored = false;
  try {
    return await withTenantContext(ctx, () =>
      inTx(async (owner) => {
        await putObject({ key: storageKey, body: upload.buffer, contentType: upload.contentType });
        stored = true;
        const { id } = await repo.insertFile(ctx.instituteId, {
          ...owner,
          fileName: fileNameFor(upload),
          storageKey,
          contentType: upload.contentType,
          sizeBytes: upload.size,
          sha256: upload.sha256,
          uploadedBy: `user:${ctx.userId}`,
        });
        return id;
      }),
    );
  } catch (err) {
    if (stored) {
      await deleteObject(storageKey).catch(() =>
        logger.warn('Could not remove an uncommitted homework file', { instituteId: ctx.instituteId }),
      );
    }
    throw err;
  }
};

export const addAttachment = (ctx, id, upload) =>
  storeFile(ctx, upload, async (save) => {
    await loadManaged(ctx, id);
    await repo.lock(ctx.instituteId, id);
    const { count } = await repo.countFiles(ctx.instituteId, id);
    if (count >= MAX_HOMEWORK_ATTACHMENTS) {
      throw conflict(`A homework can have at most ${MAX_HOMEWORK_ATTACHMENTS} attachments.`);
    }
    const fileId = await save({ homeworkId: id });
    await audit(ctx, 'HOMEWORK_ATTACHMENT_ADDED', id, { fileId, sizeBytes: upload.size });
    return getHomeworkInTx(ctx, id);
  });

export const removeFile = (ctx, id, fileId, { version }) =>
  withTenantContext(ctx, async () => {
    await loadManaged(ctx, id);
    const file = await repo.findFile(ctx.instituteId, id, fileId);
    if (!file) throw notFound('File');
    if (!(await repo.archiveFile(ctx.instituteId, fileId, version))) throw stale();
    await audit(ctx, 'HOMEWORK_FILE_REMOVED', id, { fileId, submissionId: file.submissionId });
    return { id: fileId, archived: true };
  });

export const getFileDownload = (ctx, id, fileId) =>
  withTenantContext(ctx, async () => {
    await loadVisible(ctx, id);
    const file = await repo.findFile(ctx.instituteId, id, fileId);
    if (!file) throw notFound('File');
    const link = await createDownloadUrl({
      key: file.storageKey,
      contentType: file.contentType,
      fileName: file.fileName,
    });
    return { fileId, contentType: file.contentType, ...link };
  });

// Submissions -------------------------------------------------------------------

/** Every student of the class with their submission state, plus the files of each submission. */
export const listSubmissions = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const homework = await loadVisible(ctx, id);
    const students = await repo.roster(ctx.instituteId, homework);
    return { homework, students };
  });

export const getSubmission = (ctx, id, studentId) =>
  withTenantContext(ctx, async () => {
    await loadVisible(ctx, id);
    const submission = await repo.findSubmission(ctx.instituteId, id, studentId);
    if (!submission) throw notFound('Submission');
    return { ...submission, files: await repo.listFiles(ctx.instituteId, id, submission.id) };
  });

/**
 * Hands in (or updates) a student's work. Staff record work handed in on paper or by message; late work is
 * accepted from staff but flagged. A student's own submission (Phase 9) uses `enforceDeadline`, which refuses
 * work after the deadline unless the homework accepts late submissions. Inside the tenant transaction.
 */
const saveSubmission = async (ctx, homework, studentId, { answerText, version }, { recordedBy, enforceDeadline }) => {
  const locked = await repo.lock(ctx.instituteId, homework.id);
  if (locked.status !== 'OPEN') throw conflict('This homework is closed; no more submissions are accepted.');
  const late = new Date(locked.dueAt).getTime() < Date.now();
  if (late && enforceDeadline && !locked.allowLate) {
    throw conflict('The deadline has passed.', ERROR_CODES.DEADLINE_PASSED);
  }
  const roster = await repo.roster(ctx.instituteId, homework);
  const entry = roster.find((s) => s.studentId === studentId);
  if (!entry) throw invalid('This student is not in the class or batch of this homework.');
  if (!entry.submissionId) {
    const { id } = await repo.insertSubmission(ctx.instituteId, {
      homeworkId: homework.id,
      studentId,
      answerText,
      isLate: late,
      recordedBy,
    });
    return { id, created: true };
  }
  if (entry.state === 'REVIEWED') throw conflict('This submission is already reviewed.');
  if (!version) throw invalid('version is required to change a submission.');
  const again = entry.state === 'RETURNED';
  const saved = await repo.resubmit(ctx.instituteId, entry.submissionId, version, {
    answerText,
    isLate: late,
    recordedBy,
    again,
  });
  if (!saved) throw stale();
  return { id: entry.submissionId, created: false, again };
};

export const recordSubmission = (ctx, id, studentId, payload) =>
  withTenantContext(ctx, async () => {
    const homework = await loadManaged(ctx, id);
    const result = await saveSubmission(ctx, homework, studentId, payload, {
      recordedBy: `user:${ctx.userId}`,
      enforceDeadline: false,
    });
    await audit(ctx, result.created ? 'HOMEWORK_SUBMISSION_RECORDED' : 'HOMEWORK_SUBMISSION_UPDATED', id, {
      studentId,
      submissionId: result.id,
      resubmitted: Boolean(result.again),
    });
    const submission = await repo.findSubmission(ctx.instituteId, id, studentId);
    return { ...submission, files: await repo.listFiles(ctx.instituteId, id, submission.id) };
  });

export const addSubmissionFile = (ctx, id, studentId, upload) =>
  storeFile(ctx, upload, async (save) => {
    await loadManaged(ctx, id);
    await repo.lock(ctx.instituteId, id);
    const submission = await repo.findSubmission(ctx.instituteId, id, studentId);
    if (!submission) throw conflict('Record the submission first, then attach its files.');
    if (submission.status === 'REVIEWED') throw conflict('This submission is already reviewed.');
    const { count } = await repo.countFiles(ctx.instituteId, id, submission.id);
    if (count >= MAX_SUBMISSION_FILES) throw conflict(`A submission can have at most ${MAX_SUBMISSION_FILES} files.`);
    const fileId = await save({ homeworkId: id, submissionId: submission.id });
    await audit(ctx, 'HOMEWORK_SUBMISSION_FILE_ADDED', id, { studentId, fileId, sizeBytes: upload.size });
    return { ...submission, files: await repo.listFiles(ctx.instituteId, id, submission.id) };
  });

/**
 * Reviews a submission: REVIEWED (with optional marks and feedback) or RETURNED for redo (feedback required).
 * Marks need the homework's maximum and may not exceed it. A reviewed submission can be reviewed again.
 */
export const reviewSubmission = (ctx, id, studentId, { outcome, marks = null, feedback: rawFeedback, version }) =>
  withTenantContext(ctx, async () => {
    const feedback = rawFeedback || null;
    await loadManaged(ctx, id);
    const locked = await repo.lock(ctx.instituteId, id);
    const submission = await repo.findSubmission(ctx.instituteId, id, studentId);
    if (!submission) throw conflict('This student has not submitted yet.');
    if (marks !== null) {
      if (locked.maxMarks === null) throw invalid('Set the maximum marks of the homework before giving marks.');
      if (marks > locked.maxMarks) throw invalid(`Marks cannot be more than ${locked.maxMarks}.`);
    }
    if (outcome === 'RETURNED' && !feedback) throw invalid('Say what to redo when returning work.');
    const saved = await repo.review(ctx.instituteId, submission.id, version, {
      status: outcome,
      marks,
      feedback,
      reviewedBy: `user:${ctx.userId}`,
    });
    if (!saved) throw stale();
    await audit(ctx, 'HOMEWORK_SUBMISSION_REVIEWED', id, { studentId, outcome, marks });
    return { ...(await repo.findSubmission(ctx.instituteId, id, studentId)) };
  });

// Student portal (Phase 9) ------------------------------------------------------
// The signed-in student works only on their own submission. The deadline is enforced (409 DEADLINE_PASSED
// unless the homework accepts late work); files follow the same limits as staff uploads.

/** Homework of the student's class, or one they already handed in before a class change; else 404. */
const loadOwnHomework = async (ctx, student, id) => {
  const homework = await repo.findById(ctx.instituteId, id);
  if (!homework) throw notFound();
  const inClass = homework.sectionId
    ? homework.sectionId === student.sectionId
    : batchIdsOf(student).includes(homework.batchId);
  if (!inClass && !(await repo.findSubmission(ctx.instituteId, id, student.id))) throw notFound();
  return homework;
};

/** What a student sees of a homework: no staff fields or class counts. */
const studentHomeworkView = async (ctx, homework, studentId) => {
  const submission = await repo.findSubmission(ctx.instituteId, homework.id, studentId);
  const beforeDeadline = new Date(homework.dueAt).getTime() >= Date.now();
  const { recordedBy: _recordedBy, ...own } = submission ?? {};
  return {
    id: homework.id,
    groupName: homework.groupName,
    subjectName: homework.subjectName,
    kind: homework.kind,
    title: homework.title,
    instructions: homework.instructions,
    assignedOn: homework.assignedOn,
    dueAt: homework.dueAt,
    maxMarks: homework.maxMarks,
    allowLate: homework.allowLate,
    status: homework.status,
    attachments: await repo.listFiles(ctx.instituteId, homework.id),
    submission: submission
      ? { ...own, files: await repo.listFiles(ctx.instituteId, homework.id, submission.id) }
      : null,
    canSubmit:
      homework.status === 'OPEN' &&
      (beforeDeadline || homework.allowLate) &&
      (!submission || submission.status !== 'REVIEWED'),
  };
};

export const listOwnHomework = (ctx, query) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    return repo.paginateForStudent(ctx.instituteId, {
      ...query,
      studentId: student.id,
      sectionId: student.sectionId,
      batchIds: batchIdsOf(student),
    });
  });

export const getOwnHomework = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    return studentHomeworkView(ctx, await loadOwnHomework(ctx, student, id), student.id);
  });

/** Hands in, updates, or hands in again (after "returned for redo") the student's own work. */
export const submitOwnHomework = (ctx, id, payload) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    const homework = await loadOwnHomework(ctx, student, id);
    const result = await saveSubmission(ctx, homework, student.id, payload, {
      recordedBy: `user:${ctx.userId}`,
      enforceDeadline: true,
    });
    await audit(ctx, result.created ? 'HOMEWORK_SUBMITTED_BY_STUDENT' : 'HOMEWORK_SUBMISSION_UPDATED_BY_STUDENT', id, {
      studentId: student.id,
      submissionId: result.id,
      resubmitted: Boolean(result.again),
    });
    return studentHomeworkView(ctx, homework, student.id);
  });

/** Attaches a file to the student's own submission (hand the work in first). Deadline rules apply. */
export const addOwnSubmissionFile = (ctx, id, upload) =>
  storeFile(ctx, upload, async (save) => {
    const student = await requireOwnStudent(ctx);
    const homework = await loadOwnHomework(ctx, student, id);
    const locked = await repo.lock(ctx.instituteId, id);
    if (locked.status !== 'OPEN') throw conflict('This homework is closed; no more submissions are accepted.');
    if (new Date(locked.dueAt).getTime() < Date.now() && !locked.allowLate) {
      throw conflict('The deadline has passed.', ERROR_CODES.DEADLINE_PASSED);
    }
    const submission = await repo.findSubmission(ctx.instituteId, id, student.id);
    if (!submission) throw conflict('Hand in your work first, then attach its files.');
    if (submission.status === 'REVIEWED') throw conflict('This submission is already reviewed.');
    const { count } = await repo.countFiles(ctx.instituteId, id, submission.id);
    if (count >= MAX_SUBMISSION_FILES) throw conflict(`A submission can have at most ${MAX_SUBMISSION_FILES} files.`);
    const fileId = await save({ homeworkId: id, submissionId: submission.id });
    await audit(ctx, 'HOMEWORK_SUBMISSION_FILE_ADDED_BY_STUDENT', id, {
      studentId: student.id,
      fileId,
      sizeBytes: upload.size,
    });
    return studentHomeworkView(ctx, homework, student.id);
  });

/** Download link for a homework attachment or a file of the student's own submission. */
export const getOwnFileDownload = (ctx, id, fileId) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    await loadOwnHomework(ctx, student, id);
    const file = await repo.findFile(ctx.instituteId, id, fileId);
    if (!file) throw notFound('File');
    if (file.submissionId) {
      const mine = await repo.findSubmission(ctx.instituteId, id, student.id);
      if (!mine || mine.id !== file.submissionId) throw notFound('File');
    }
    const link = await createDownloadUrl({
      key: file.storageKey,
      contentType: file.contentType,
      fileName: file.fileName,
    });
    return { fileId, contentType: file.contentType, ...link };
  });

// Dashboard -----------------------------------------------------------------------

/** Teachers see their own homework; academic managers every homework in their branches. In a transaction. */
export const homeworkSummary = async (ctx) => {
  if (isManager(ctx)) return repo.summary(ctx.instituteId, null, null);
  return repo.summary(ctx.instituteId, null, ctx.memberId);
};
