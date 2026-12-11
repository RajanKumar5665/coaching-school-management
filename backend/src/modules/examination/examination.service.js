import crypto from 'node:crypto';

import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { teacherRepository } from '../teacher/teacher.repository.js';
import { assertTeachesInGroup } from '../teacher/teacher.service.js';
import { examinationRepository as repo } from './examination.repository.js';
import { finalizeOnlinePapers } from './online-exam.service.js';

const notFound = (what = 'Exam') =>
  new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const conflict = (message, code = ERROR_CODES.INVALID_STATE_TRANSITION, details) =>
  new AppError(message, { statusCode: 409, code, details });
const stale = (what = 'This exam') =>
  conflict(`${what} changed since you loaded it. Reload and try again.`, ERROR_CODES.STALE_RESOURCE);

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

/** Exam managers set up, review and publish exams and enter marks for every class. */
const isExamManager = (ctx) => ctx.permissions.includes(P.ACADEMIC_CREATE_EXAMS);
const actorLabel = (ctx) => `user:${ctx.userId}`;

const STATUS_LABEL = {
  DRAFT: 'a draft',
  MARKS_ENTRY: 'open for marks entry',
  REVIEW: 'under review',
  PUBLISHED: 'published',
};
const assertStatus = (exam, allowed, action) => {
  if (!allowed.includes(exam.status)) {
    throw conflict(`Cannot ${action}: the exam is ${STATUS_LABEL[exam.status]}.`);
  }
};

// Unambiguous characters (no 0/O, 1/I) for codes people type from a printed marksheet.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newVerificationCode = () =>
  Array.from(crypto.randomBytes(12), (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');

// Grading scales -----------------------------------------------------------------------------------

/** Bands must have distinct grades and thresholds, and one must start at 0% so every score has a grade. */
const normalizeBands = (bands) => {
  const grades = new Set(bands.map((b) => b.grade.toUpperCase()));
  const thresholds = new Set(bands.map((b) => b.minPercent));
  if (grades.size !== bands.length) throw invalid('Each grade may appear only once.');
  if (thresholds.size !== bands.length) throw invalid('Each band needs its own minimum percentage.');
  if (!thresholds.has(0)) throw invalid('The lowest band must start at 0% so every score gets a grade.');
  return [...bands].sort((a, b) => b.minPercent - a.minPercent);
};

export const listScales = (ctx) => withTenantContext(ctx, () => repo.listScales(ctx.instituteId));

export const createScale = (ctx, { name, isDefault, bands }) =>
  withTenantContext(ctx, async () => {
    const ordered = normalizeBands(bands);
    const makeDefault = isDefault || !(await repo.findDefaultScaleId(ctx.instituteId));
    if (makeDefault) await repo.clearDefaultScale(ctx.instituteId);
    const { id } = await repo.insertScale(ctx.instituteId, { name, isDefault: makeDefault });
    await repo.replaceBands(ctx.instituteId, id, ordered);
    await audit(ctx, 'GRADING_SCALE_CREATED', 'grading_scale', id, { name, bands: ordered.length });
    return repo.findScale(ctx.instituteId, id);
  });

/**
 * Name, default flag and bands may change. Published results keep the grades they were published with;
 * exams not yet published grade with the new bands.
 */
export const updateScale = (ctx, scaleId, { version, name, isDefault, bands }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findScale(ctx.instituteId, scaleId);
    if (!current) throw notFound('Grading scale');
    if (isDefault === false && current.isDefault) {
      throw invalid('Make another scale the default instead of switching this one off.');
    }
    if (isDefault && !current.isDefault) await repo.clearDefaultScale(ctx.instituteId);
    if (!(await repo.updateScale(ctx.instituteId, scaleId, version, { name, isDefault }))) throw stale('This scale');
    if (bands) await repo.replaceBands(ctx.instituteId, scaleId, normalizeBands(bands));
    await audit(ctx, 'GRADING_SCALE_UPDATED', 'grading_scale', scaleId, {
      name,
      isDefault,
      bands: bands?.length,
    });
    return repo.findScale(ctx.instituteId, scaleId);
  });

// Exams --------------------------------------------------------------------------------------------

/** A course batch target must belong to the course; the grading scale must exist. Inside the transaction. */
const assertTarget = async (ctx, { academicSessionId, standardId, courseId, batchId, gradingScaleId }) => {
  await assertLiveReferences(ctx.instituteId, { academicSessionId, standardId, courseId, batchId });
  if (batchId) {
    const batch = await repo.batchCourseId(ctx.instituteId, batchId);
    if (batch?.courseId !== courseId) throw invalid('The batch does not belong to the selected course.');
  }
  if (gradingScaleId && !(await repo.scaleExists(ctx.instituteId, gradingScaleId))) {
    throw invalid('Referenced grading scale does not exist in this institute.');
  }
};

const loadVisible = async (ctx, examId) => {
  const exam = await repo.findById(ctx.instituteId, examId);
  if (!exam) throw notFound();
  if (isExamManager(ctx)) return exam;
  // Teachers see exams once marks entry opens, and only when they hold a marks sheet in it.
  if (exam.status === 'DRAFT' || (await repo.listSheets(ctx.instituteId, examId, ctx.memberId)).length === 0) {
    throw notFound();
  }
  return exam;
};

const lockExam = async (ctx, examId, version) => {
  const exam = await repo.lock(ctx.instituteId, examId);
  if (!exam) throw notFound();
  if (version != null && exam.version !== version) throw stale();
  return exam;
};

export const listExams = (ctx, query) =>
  withTenantContext(ctx, async () => {
    if (isExamManager(ctx)) return repo.paginate(ctx.instituteId, query, null);
    // Teachers: exams of the sections and batches they teach or class-teach (not every class they may view).
    const { sectionIds, batchIds } = await teacherRepository.allocatedGroupsForMember(ctx.instituteId, ctx.memberId);
    return repo.paginate(ctx.instituteId, query, { sectionIds, batchIds });
  });

export const getExam = (ctx, examId) =>
  withTenantContext(ctx, async () => {
    const exam = await loadVisible(ctx, examId);
    const papers = await repo.listPapers(ctx.instituteId, examId);
    return { ...exam, papers };
  });

export const createExam = (ctx, payload) =>
  withTenantContext(ctx, async () => {
    await assertTarget(ctx, payload);
    const gradingScaleId = payload.gradingScaleId ?? (await repo.findDefaultScaleId(ctx.instituteId))?.id ?? null;
    const { id } = await repo.insert(ctx.instituteId, { ...payload, gradingScaleId }, ctx.memberId);
    await audit(ctx, 'EXAM_CREATED', 'exam', id, { name: payload.name, examType: payload.examType });
    return { ...(await repo.findById(ctx.instituteId, id)), papers: [] };
  });

/** Details change until publication; the class or course only while the exam is a draft. */
export const updateExam = (ctx, examId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId, version);
    assertStatus(exam, ['DRAFT', 'MARKS_ENTRY', 'REVIEW'], 'edit it');
    const retarget = ['standardId', 'courseId', 'batchId'].some((k) => Object.hasOwn(changes, k));
    if (retarget) {
      if (exam.status !== 'DRAFT') throw conflict('The class or course can only change while the exam is a draft.');
      const target = {
        standardId: changes.standardId ?? null,
        courseId: changes.courseId ?? null,
        batchId: changes.batchId ?? null,
      };
      if (Boolean(target.standardId) === Boolean(target.courseId)) {
        throw invalid('Choose either a class or a course for the exam.');
      }
      Object.assign(changes, target);
    }
    const current = await repo.findById(ctx.instituteId, examId);
    const startsOn = changes.startsOn ?? current.startsOn;
    const endsOn = changes.endsOn ?? current.endsOn;
    if (endsOn < startsOn) throw invalid('The exam cannot end before it starts.');
    await assertTarget(ctx, {
      academicSessionId: changes.academicSessionId,
      standardId: changes.standardId,
      courseId: changes.courseId ?? (changes.batchId ? current.courseId : undefined),
      batchId: changes.batchId,
      gradingScaleId: changes.gradingScaleId,
    });
    if (!(await repo.update(ctx.instituteId, examId, version, changes))) throw stale();
    await audit(ctx, 'EXAM_UPDATED', 'exam', examId, changes);
    return getExamInTx(ctx, examId);
  });

const getExamInTx = async (ctx, examId) => ({
  ...(await repo.findById(ctx.instituteId, examId)),
  papers: await repo.listPapers(ctx.instituteId, examId),
});

export const deleteExam = (ctx, examId, { version }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId, version);
    assertStatus(exam, ['DRAFT'], 'delete it');
    await repo.softDelete(ctx.instituteId, examId);
    await audit(ctx, 'EXAM_DELETED', 'exam', examId, { name: exam.name });
    return { id: examId, deleted: true };
  });

// Papers -------------------------------------------------------------------------------------------

const assertSubjectFits = async (ctx, exam, subjectId) => {
  const subject = await repo.subjectParents(ctx.instituteId, subjectId);
  if (!subject) throw invalid('Referenced subject does not exist in this institute.');
  const fits = exam.standardId
    ? !subject.courseId && (!subject.standardId || subject.standardId === exam.standardId)
    : !subject.standardId && (!subject.courseId || subject.courseId === exam.courseId);
  if (!fits) throw invalid('The subject is not taught in this exam’s class or course.');
};

const assertPassWithinMax = ({ maxMarks, passMarks }) => {
  if (passMarks > maxMarks) throw invalid('Pass marks cannot exceed the maximum marks.');
};

export const addPaper = (ctx, examId, payload) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId);
    assertStatus(exam, ['DRAFT', 'MARKS_ENTRY'], 'add a paper');
    await assertSubjectFits(ctx, exam, payload.subjectId);
    assertPassWithinMax(payload);
    const { id } = await repo.insertPaper(ctx.instituteId, examId, payload);
    await audit(ctx, 'EXAM_PAPER_ADDED', 'exam', examId, { paperId: id, subjectId: payload.subjectId });
    return repo.findPaper(ctx.instituteId, examId, id);
  });

const ONLINE_FIELDS = ['durationMinutes', 'opensAt', 'closesAt', 'shuffleQuestions'];

/**
 * Online papers: the maximum is the total of the questions once there are any; after students have
 * started, only the closing time may change (later only) and the attempts keep their deadlines.
 */
const assertPaperChange = (paper, changes) => {
  const touched = ONLINE_FIELDS.filter((k) => Object.hasOwn(changes, k));
  if (paper.mode === 'OFFLINE') {
    if (touched.length > 0) throw invalid('Duration and the test window apply to online papers only.');
    return;
  }
  if (Object.hasOwn(changes, 'maxMarks') && paper.questionCount > 0 && changes.maxMarks !== paper.maxMarks) {
    throw invalid('An online paper’s maximum is the total of its questions.');
  }
  const opensAt = changes.opensAt ?? new Date(paper.opensAt);
  const closesAt = changes.closesAt ?? new Date(paper.closesAt);
  if (closesAt <= opensAt) throw invalid('The test must close after it opens.');
  if (paper.attemptCount > 0) {
    if (touched.some((k) => k !== 'closesAt')) {
      throw conflict('Students have started this test; only its closing time can change.');
    }
    if (changes.closesAt && changes.closesAt < new Date(paper.closesAt)) {
      throw conflict('Students have started this test; it can close later, not earlier.');
    }
  }
};

export const updatePaper = (ctx, examId, paperId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId);
    assertStatus(exam, ['DRAFT', 'MARKS_ENTRY'], 'change a paper');
    const paper = await repo.findPaper(ctx.instituteId, examId, paperId);
    if (!paper) throw notFound('Paper');
    assertPaperChange(paper, changes);
    assertPassWithinMax({
      maxMarks: changes.maxMarks ?? paper.maxMarks,
      passMarks: changes.passMarks ?? paper.passMarks,
    });
    if (!(await repo.updatePaper(ctx.instituteId, examId, paperId, version, changes))) throw stale('This paper');
    await audit(ctx, 'EXAM_PAPER_UPDATED', 'exam', examId, { paperId, ...changes });
    return repo.findPaper(ctx.instituteId, examId, paperId);
  });

export const removePaper = (ctx, examId, paperId, { version }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId);
    assertStatus(exam, ['DRAFT', 'MARKS_ENTRY'], 'remove a paper');
    const paper = await repo.findPaper(ctx.instituteId, examId, paperId);
    if (!paper) throw notFound('Paper');
    if (paper.marksEntered > 0) throw conflict('Marks are already entered for this paper; it cannot be removed.');
    if (paper.attemptCount > 0) throw conflict('Students have taken this online test; it cannot be removed.');
    if (!(await repo.deletePaper(ctx.instituteId, examId, paperId, version))) throw stale('This paper');
    await audit(ctx, 'EXAM_PAPER_REMOVED', 'exam', examId, { paperId, subjectId: paper.subjectId });
    return { id: paperId, deleted: true };
  });

// Status -------------------------------------------------------------------------------------------

/**
 * DRAFT -> MARKS_ENTRY (needs a paper); MARKS_ENTRY -> REVIEW (every student has marks or is marked
 * absent in every paper); REVIEW -> MARKS_ENTRY (reopen). Publishing and withdrawing have their own calls.
 */
const TRANSITIONS = {
  MARKS_ENTRY: ['DRAFT', 'REVIEW'],
  REVIEW: ['MARKS_ENTRY'],
};

export const changeStatus = (ctx, examId, { status, version }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId, version);
    if (!TRANSITIONS[status]?.includes(exam.status)) {
      throw conflict(`An exam that is ${STATUS_LABEL[exam.status]} cannot move to ${STATUS_LABEL[status]}.`);
    }
    if (status === 'MARKS_ENTRY' && exam.status === 'DRAFT') {
      const papers = await repo.listPapers(ctx.instituteId, examId);
      if (papers.length === 0) throw conflict('Add at least one paper before opening marks entry.');
      const empty = papers.filter((p) => p.mode === 'ONLINE' && p.questionCount === 0);
      if (empty.length > 0) {
        throw conflict(`Add questions to the online test first (${empty.map((p) => p.subjectName).join(', ')}).`);
      }
    }
    if (status === 'REVIEW') {
      // Online tests: grade attempts left open and mark students who never started absent.
      await finalizeOnlinePapers(ctx, examId);
      const missing = (await repo.missingMarks(ctx.instituteId, examId)).filter((m) => m.missing > 0);
      if (missing.length > 0) {
        const total = missing.reduce((sum, m) => sum + m.missing, 0);
        throw conflict(
          `${total} marks are still missing (${missing.map((m) => `${m.subjectName}: ${m.missing}`).join(', ')}). ` +
            'Enter them or mark the students absent.',
          ERROR_CODES.INVALID_STATE_TRANSITION,
          { missing },
        );
      }
    }
    await repo.setStatus(ctx.instituteId, examId, status);
    await audit(ctx, 'EXAM_STATUS_CHANGED', 'exam', examId, { from: exam.status, to: status });
    return getExamInTx(ctx, examId);
  });

/** Freezes every student's result (a new round) with a verification code each. Only from REVIEW. */
export const publishExam = (ctx, examId, { version }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId, version);
    assertStatus(exam, ['REVIEW'], 'publish it');
    const results = await repo.computeResults(ctx.instituteId, examId);
    if (results.length === 0) throw conflict('There are no students with results to publish.');
    const round = exam.publicationRound + 1;
    await repo.insertResults(
      ctx.instituteId,
      examId,
      round,
      results.map((r) => ({ ...r, verificationCode: newVerificationCode() })),
      actorLabel(ctx),
    );
    await repo.setStatus(ctx.instituteId, examId, 'PUBLISHED', {
      publicationRound: round,
      publishedBy: actorLabel(ctx),
    });
    await audit(ctx, 'EXAM_PUBLISHED', 'exam', examId, { round, students: results.length });
    return getExamInTx(ctx, examId);
  });

/** Takes a publication back to REVIEW. The published round stays on record, marked superseded. */
export const withdrawPublication = (ctx, examId, { version, reason }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId, version);
    assertStatus(exam, ['PUBLISHED'], 'withdraw the results');
    const superseded = await repo.supersedeResults(ctx.instituteId, examId);
    await repo.setStatus(ctx.instituteId, examId, 'REVIEW');
    await audit(ctx, 'EXAM_PUBLICATION_WITHDRAWN', 'exam', examId, {
      round: exam.publicationRound,
      results: superseded.length,
      reason,
    });
    return getExamInTx(ctx, examId);
  });

// Marks --------------------------------------------------------------------------------------------

export const listSheets = (ctx, examId) =>
  withTenantContext(ctx, async () => {
    await loadVisible(ctx, examId);
    return repo.listSheets(ctx.instituteId, examId, isExamManager(ctx) ? null : ctx.memberId);
  });

/** The paper must be this exam's and the group one of its sections or batches; teachers need to teach it. */
const assertSheetAccess = async (ctx, examId, paperId, group) => {
  const paper = await repo.findPaper(ctx.instituteId, examId, paperId);
  if (!paper) throw notFound('Paper');
  if (!(await repo.isExamGroup(ctx.instituteId, examId, group))) {
    throw invalid('The section or batch is not part of this exam.');
  }
  if (!isExamManager(ctx)) await assertTeachesInGroup(ctx, paper.subjectId, group);
  return paper;
};

const groupOf = ({ sectionId, batchId }) => ({ sectionId: sectionId ?? null, batchId: batchId ?? null });

export const getMarksSheet = (ctx, examId, paperId, query) =>
  withTenantContext(ctx, async () => {
    const exam = await loadVisible(ctx, examId);
    const group = groupOf(query);
    const paper = await assertSheetAccess(ctx, examId, paperId, group);
    const students = await repo.marksSheet(ctx.instituteId, examId, paperId, group);
    return { exam: { id: exam.id, name: exam.name, status: exam.status }, paper, ...group, students };
  });

/**
 * Saves a sheet's changed rows in one transaction: marks within the paper's maximum, or absent. Each
 * existing row must carry the version the client loaded; a concurrent change rolls the whole save back.
 */
export const saveMarks = (ctx, examId, paperId, { sectionId, batchId, entries }) =>
  withTenantContext(ctx, async () => {
    const exam = await lockExam(ctx, examId);
    if (exam.status !== 'MARKS_ENTRY') {
      throw conflict(
        `Marks cannot be changed: the exam is ${STATUS_LABEL[exam.status]}.`,
        ERROR_CODES.IMMUTABLE_RECORD,
      );
    }
    const group = groupOf({ sectionId, batchId });
    const paper = await assertSheetAccess(ctx, examId, paperId, group);
    if (paper.mode === 'ONLINE') {
      throw conflict('Marks for an online test come from the students’ attempts.', ERROR_CODES.IMMUTABLE_RECORD);
    }
    const onSheet = new Set((await repo.marksSheet(ctx.instituteId, examId, paperId, group)).map((s) => s.studentId));
    const seen = new Set();
    for (const entry of entries) {
      if (!onSheet.has(entry.studentId)) throw invalid('A student in the list is not on this marks sheet.');
      if (seen.has(entry.studentId)) throw invalid('A student appears twice in the list.');
      seen.add(entry.studentId);
      if (!entry.isAbsent && (entry.marks == null || entry.marks > paper.maxMarks)) {
        throw invalid(`Marks must be between 0 and ${paper.maxMarks}, or the student marked absent.`);
      }
    }
    const saved = await repo.saveMarks(ctx.instituteId, examId, paperId, entries, actorLabel(ctx));
    if (saved.inserted + saved.updated !== saved.expected) throw stale('This marks sheet');
    await audit(ctx, 'EXAM_MARKS_SAVED', 'exam', examId, {
      paperId,
      ...group,
      inserted: saved.inserted,
      updated: saved.updated,
    });
    return {
      saved: saved.inserted + saved.updated,
      students: await repo.marksSheet(ctx.instituteId, examId, paperId, group),
    };
  });

// Results ------------------------------------------------------------------------------------------

/** Published results when the exam is published; otherwise the provisional result from current marks. */
export const getResults = (ctx, examId) =>
  withTenantContext(ctx, async () => {
    const exam = await repo.findById(ctx.instituteId, examId);
    if (!exam) throw notFound();
    const published = exam.status === 'PUBLISHED';
    const results = published
      ? await repo.publishedResults(ctx.instituteId, examId)
      : await repo.computeResults(ctx.instituteId, examId);
    const papers = await repo.paperStatistics(ctx.instituteId, examId);
    const counted = results.filter((r) => r.outcome !== 'ABSENT');
    return {
      exam,
      provisional: !published,
      summary: {
        students: results.length,
        passed: results.filter((r) => r.outcome === 'PASS').length,
        failed: results.filter((r) => r.outcome === 'FAIL').length,
        absent: results.length - counted.length,
        averagePercentage: counted.length
          ? Math.round((counted.reduce((sum, r) => sum + r.percentage, 0) / counted.length) * 100) / 100
          : null,
        highestPercentage: counted.length ? Math.max(...counted.map((r) => r.percentage)) : null,
      },
      papers,
      results,
    };
  });

/** One student's published result, for the marksheet. */
export const getStudentResult = (ctx, examId, studentId) =>
  withTenantContext(ctx, async () => {
    const exam = await repo.findById(ctx.instituteId, examId);
    if (!exam) throw notFound();
    if (exam.status !== 'PUBLISHED') throw conflict('Marksheets are available once the result is published.');
    const result = await repo.publishedResult(ctx.instituteId, examId, studentId);
    if (!result) throw notFound('Result');
    return { exam, result };
  });
