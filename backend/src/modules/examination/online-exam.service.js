import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { examinationRepository as examRepo } from './examination.repository.js';
import { buildQuestion, gradeAttempt, marksFromScore, normalizeAnswer, shuffled } from './online-exam.helper.js';
import { onlineExamRepository as repo } from './online-exam.repository.js';

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const conflict = (message, code = ERROR_CODES.INVALID_STATE_TRANSITION) =>
  new AppError(message, { statusCode: 409, code });
const stale = (what) =>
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

/** Bank validation errors from the helper become 400s. */
const build = (input) => {
  try {
    return buildQuestion(input);
  } catch (err) {
    if (err.invalidQuestion) throw invalid(err.message);
    throw err;
  }
};

const assertNegativeWithinMarks = ({ marks, negativeMarks }) => {
  if (negativeMarks > marks) throw invalid('Negative marks cannot exceed the marks of the question.');
};

// Question bank ------------------------------------------------------------------------------------

export const listQuestions = (ctx, query) =>
  withTenantContext(ctx, () => repo.paginateQuestions(ctx.instituteId, query));

export const getQuestion = (ctx, questionId) =>
  withTenantContext(ctx, async () => {
    const question = await repo.findQuestion(ctx.instituteId, questionId);
    if (!question) throw notFound('Question');
    return question;
  });

/**
 * Adds one question to the bank inside the caller's tenant transaction (also used when questions drafted
 * by the AI generator are saved). `source` goes to the audit record.
 */
export const addBankQuestion = async (ctx, payload, { source = null } = {}) => {
  const subject = await examRepo.subjectParents(ctx.instituteId, payload.subjectId);
  if (!subject) throw invalid('Referenced subject does not exist in this institute.');
  assertNegativeWithinMarks(payload);
  const { options, answer } = build(payload);
  const { id } = await repo.insertQuestion(ctx.instituteId, { ...payload, options, answer }, ctx.memberId);
  await audit(ctx, 'QUESTION_CREATED', 'question', id, {
    subjectId: payload.subjectId,
    questionType: payload.questionType,
    ...(source ? { source } : {}),
  });
  return id;
};

export const createQuestion = (ctx, payload) =>
  withTenantContext(ctx, async () => repo.findQuestion(ctx.instituteId, await addBankQuestion(ctx, payload)));

/**
 * Edits apply to the bank only: papers keep the copy they were given. The type and subject are fixed.
 * Changing the options needs the correct answer again (the letters may mean different options).
 */
export const updateQuestion = (ctx, questionId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findQuestion(ctx.instituteId, questionId);
    if (!current) throw notFound('Question');
    if (current.version !== version) throw stale('This question');
    if (changes.options !== undefined && changes.correct === undefined) {
      throw invalid('Mark the correct answer again when changing the options.');
    }
    const content =
      changes.correct === undefined
        ? { options: current.options, answer: current.answer }
        : build({
            questionType: current.questionType,
            options: changes.options ?? current.options.map((o) => o.text),
            correct: changes.correct,
          });
    const next = {
      text: changes.text ?? current.text,
      explanation: changes.explanation === undefined ? current.explanation : changes.explanation,
      marks: changes.marks ?? current.marks,
      negativeMarks: changes.negativeMarks ?? current.negativeMarks,
      difficulty: changes.difficulty ?? current.difficulty,
      topic: changes.topic === undefined ? current.topic : changes.topic,
      isActive: changes.isActive ?? current.isActive,
      ...content,
    };
    assertNegativeWithinMarks(next);
    if (!(await repo.updateQuestion(ctx.instituteId, questionId, version, next))) throw stale('This question');
    await audit(ctx, 'QUESTION_UPDATED', 'question', questionId, {
      fields: Object.keys(changes),
      isActive: next.isActive,
    });
    return repo.findQuestion(ctx.instituteId, questionId);
  });

// Questions of an online paper ---------------------------------------------------------------------

/** The exam (locked) and its online paper; questions change only before results are reviewed. */
const loadOnlinePaper = async (ctx, examId, paperId) => {
  const exam = await examRepo.lock(ctx.instituteId, examId);
  if (!exam) throw notFound('Exam');
  const paper = await examRepo.findPaper(ctx.instituteId, examId, paperId);
  if (!paper) throw notFound('Paper');
  if (paper.mode !== 'ONLINE') throw conflict('This paper is taken on paper; it has no online questions.');
  return { exam, paper };
};

const assertQuestionsEditable = (exam, paper) => {
  if (!['DRAFT', 'MARKS_ENTRY'].includes(exam.status)) {
    throw conflict('Questions can change only while the exam is a draft or open for marks entry.');
  }
  if (paper.attemptCount > 0) {
    throw conflict('Students have started this test; its questions are frozen.', ERROR_CODES.IMMUTABLE_RECORD);
  }
};

const paperWithQuestions = async (ctx, examId, paperId) => ({
  paper: await examRepo.findPaper(ctx.instituteId, examId, paperId),
  questions: await repo.listPaperQuestions(ctx.instituteId, paperId),
});

export const listPaperQuestions = (ctx, examId, paperId) =>
  withTenantContext(ctx, async () => {
    await loadOnlinePaper(ctx, examId, paperId);
    return paperWithQuestions(ctx, examId, paperId);
  });

export const addPaperQuestions = (ctx, examId, paperId, { questionIds }) =>
  withTenantContext(ctx, async () => {
    const { exam, paper } = await loadOnlinePaper(ctx, examId, paperId);
    assertQuestionsEditable(exam, paper);
    if ((await repo.countFitting(ctx.instituteId, paper.subjectId, questionIds)) !== questionIds.length) {
      throw invalid(`Every question must be an active ${paper.subjectName} question from the bank.`);
    }
    if (paper.questionCount + questionIds.length > 500) throw invalid('A test can have at most 500 questions.');
    const added = await repo.addPaperQuestions(ctx.instituteId, paperId, paper.subjectId, questionIds);
    await repo.syncPaperMax(ctx.instituteId, paperId);
    await audit(ctx, 'EXAM_PAPER_QUESTIONS_ADDED', 'exam', examId, { paperId, added: added.length });
    return { added: added.length, ...(await paperWithQuestions(ctx, examId, paperId)) };
  });

export const removePaperQuestion = (ctx, examId, paperId, paperQuestionId) =>
  withTenantContext(ctx, async () => {
    const { exam, paper } = await loadOnlinePaper(ctx, examId, paperId);
    assertQuestionsEditable(exam, paper);
    if (!(await repo.removePaperQuestion(ctx.instituteId, paperId, paperQuestionId))) throw notFound('Question');
    await repo.renumber(ctx.instituteId, paperId);
    await repo.syncPaperMax(ctx.instituteId, paperId);
    await audit(ctx, 'EXAM_PAPER_QUESTION_REMOVED', 'exam', examId, { paperId, paperQuestionId });
    return paperWithQuestions(ctx, examId, paperId);
  });

export const listAttempts = (ctx, examId, paperId) =>
  withTenantContext(ctx, async () => {
    const { paper } = await loadOnlinePaper(ctx, examId, paperId);
    return { paper, attempts: await repo.attemptsForPaper(ctx.instituteId, paperId) };
  });

// Grading ------------------------------------------------------------------------------------------

/** Saved answers by paper question; an empty object is a cleared answer. */
const answersOf = async (instituteId, attemptId) =>
  new Map(
    (await repo.listAnswers(instituteId, attemptId))
      .filter((a) => a.answer && Object.keys(a.answer).length > 0)
      .map((a) => [a.paperQuestionId, a.answer]),
  );

/**
 * Grades a locked attempt in progress and closes it; the score (clamped to 0..maximum) becomes the
 * student's marks for the paper. Returns false when another request closed it first.
 */
const closeAttempt = async (instituteId, attempt, { auto, enteredBy }) => {
  const questions = await repo.listPaperQuestions(instituteId, attempt.paperId);
  const graded = gradeAttempt(questions, await answersOf(instituteId, attempt.id));
  if (!(await repo.finishAttempt(instituteId, attempt.id, { ...graded, auto }))) return false;
  const header = await repo.paperHeader(instituteId, attempt.paperId);
  await repo.upsertOnlineMarks(
    instituteId,
    attempt.examId,
    attempt.paperId,
    attempt.studentId,
    marksFromScore(graded.score, header.maxMarks),
    enteredBy,
  );
  return true;
};

/** Closes every attempt past its deadline (one paper, or the whole institute). Inside a transaction. */
export const closeExpiredAttempts = async (instituteId, { paperId = null, enteredBy }) => {
  let closed = 0;
  for (const { id } of await repo.expiredAttempts(instituteId, paperId)) {
    const attempt = await repo.lockAttempt(instituteId, id);
    if (attempt?.status === 'IN_PROGRESS' && (await closeAttempt(instituteId, attempt, { auto: true, enteredBy }))) {
      closed += 1;
    }
  }
  return closed;
};

/**
 * Before an exam moves to review: every online test must have closed; attempts left open are graded and
 * students who never started are marked absent. Called by changeStatus inside its transaction.
 */
export const finalizeOnlinePapers = async (ctx, examId) => {
  const papers = (await examRepo.listPapers(ctx.instituteId, examId)).filter((p) => p.mode === 'ONLINE');
  const enteredBy = `user:${ctx.userId}`;
  for (const paper of papers) {
    if (new Date(paper.closesAt) > new Date()) {
      throw conflict(`The ${paper.subjectName} online test is open until ${new Date(paper.closesAt).toISOString()}.`);
    }
    await closeExpiredAttempts(ctx.instituteId, { paperId: paper.id, enteredBy });
    if ((await repo.inProgressCount(ctx.instituteId, paper.id)).n > 0) {
      throw conflict(`Some ${paper.subjectName} attempts are still running. Try again in a minute.`);
    }
    await repo.markNonAttemptersAbsent(ctx.instituteId, examId, paper.id, enteredBy);
  }
};

// Student portal -----------------------------------------------------------------------------------

/** The active student record linked to the signed-in account. */
const currentStudent = async (ctx) => {
  const student = await repo.studentForUser(ctx.instituteId, ctx.userId);
  if (!student) {
    throw new AppError('Your account is not linked to a student record.', {
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  }
  if (student.status !== 'ACTIVE') {
    throw new AppError('Your student record is not active.', { statusCode: 403, code: ERROR_CODES.FORBIDDEN });
  }
  return student;
};

/** What the student sees: the questions in their order, never the answers or the score before results. */
const attemptView = async (instituteId, attempt) => {
  const header = await repo.paperHeader(instituteId, attempt.paperId);
  const base = {
    id: attempt.id,
    paperId: attempt.paperId,
    examName: header.examName,
    subjectName: header.subjectName,
    status: attempt.status,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    autoSubmitted: attempt.autoSubmitted,
    serverNow: new Date().toISOString(),
  };
  if (attempt.status !== 'IN_PROGRESS') return base;
  const byId = new Map((await repo.listPaperQuestions(instituteId, attempt.paperId)).map((q) => [q.id, q]));
  const answers = await answersOf(instituteId, attempt.id);
  return {
    ...base,
    questions: attempt.questionOrder.map((id, index) => {
      const q = byId.get(id);
      return {
        id: q.id,
        number: index + 1,
        questionType: q.questionType,
        text: q.text,
        options: q.options,
        marks: q.marks,
        negativeMarks: q.negativeMarks,
        answer: answers.get(q.id) ?? null,
      };
    }),
  };
};

const studentEntry = (studentUserId) => `student:${studentUserId}`;

/** Online tests of exams open for marks entry that the student sits, with their attempt state. */
export const listMyTests = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await currentStudent(ctx);
    return {
      student: { fullName: student.fullName, studentCode: student.studentCode },
      serverNow: new Date().toISOString(),
      tests: await repo.papersForStudent(ctx.instituteId, student.id),
    };
  });

/** The student's own attempt, locked; anyone else's is "not found". */
const lockOwnAttempt = async (ctx, attemptId) => {
  const student = await currentStudent(ctx);
  const attempt = await repo.lockAttempt(ctx.instituteId, attemptId);
  if (!attempt || attempt.studentId !== student.id) throw notFound('Attempt');
  return attempt;
};

const isExpired = (attempt) => new Date(attempt.deadlineAt) <= new Date();

/**
 * Starts the test, or resumes the attempt already started. One attempt per student and paper, only
 * within the window, and never past the window's close.
 */
export const startAttempt = (ctx, paperId) =>
  withTenantContext(ctx, async () => {
    const student = await currentStudent(ctx);
    const paper = await repo.lockPaper(ctx.instituteId, paperId);
    if (
      !paper ||
      paper.mode !== 'ONLINE' ||
      paper.examStatus !== 'MARKS_ENTRY' ||
      !(await repo.studentInPaper(ctx.instituteId, paperId, student.id))
    ) {
      throw notFound('Test');
    }
    const existing = await repo.findAttemptFor(ctx.instituteId, paperId, student.id);
    if (existing) {
      if (existing.status === 'IN_PROGRESS' && isExpired(existing)) {
        const attempt = await repo.lockAttempt(ctx.instituteId, existing.id);
        await closeAttempt(ctx.instituteId, attempt, { auto: true, enteredBy: studentEntry(ctx.userId) });
      }
      return attemptView(ctx.instituteId, await repo.findAttempt(ctx.instituteId, existing.id));
    }
    const now = new Date(paper.now);
    if (now < new Date(paper.opensAt)) throw conflict('This test has not opened yet.');
    if (now >= new Date(paper.closesAt)) throw conflict('This test has closed.');
    const ids = (await repo.listPaperQuestions(ctx.instituteId, paperId)).map((q) => q.id);
    if (ids.length === 0) throw conflict('This test has no questions yet.');
    const created = await repo.insertAttempt(ctx.instituteId, {
      examId: paper.examId,
      paperId,
      studentId: student.id,
      questionOrder: paper.shuffleQuestions ? shuffled(ids) : ids,
      durationMinutes: paper.durationMinutes,
      closesAt: paper.closesAt,
      ipAddress: ctx.ipAddress,
    });
    // The paper row is locked, so a concurrent start of the same student waits and then resumes.
    const attempt = await repo.findAttempt(
      ctx.instituteId,
      created?.id ?? (await repo.findAttemptFor(ctx.instituteId, paperId, student.id)).id,
    );
    await audit(ctx, 'EXAM_ATTEMPT_STARTED', 'exam_attempt', attempt.id, { paperId, studentId: student.id });
    return attemptView(ctx.instituteId, attempt);
  });

export const getAttempt = (ctx, attemptId) =>
  withTenantContext(ctx, async () => {
    const attempt = await lockOwnAttempt(ctx, attemptId);
    if (attempt.status === 'IN_PROGRESS' && isExpired(attempt)) {
      await closeAttempt(ctx.instituteId, attempt, { auto: true, enteredBy: studentEntry(ctx.userId) });
    }
    return attemptView(ctx.instituteId, await repo.findAttempt(ctx.instituteId, attemptId));
  });

/** Saves (or clears, with null) one answer. The database refuses it after the deadline. */
export const saveAnswer = (ctx, attemptId, { paperQuestionId, answer }) =>
  withTenantContext(ctx, async () => {
    const attempt = await lockOwnAttempt(ctx, attemptId);
    if (attempt.status !== 'IN_PROGRESS' || isExpired(attempt)) {
      throw conflict('Time is up; answers can no longer change.', ERROR_CODES.IMMUTABLE_RECORD);
    }
    const question = (await repo.listPaperQuestions(ctx.instituteId, attempt.paperId)).find(
      (q) => q.id === paperQuestionId,
    );
    if (!question || !attempt.questionOrder.includes(paperQuestionId)) {
      throw invalid('The question is not part of this test.');
    }
    let normalized;
    try {
      normalized = normalizeAnswer(question, answer);
    } catch (err) {
      if (err.invalidQuestion) throw invalid(err.message);
      throw err;
    }
    const saved = normalized
      ? await repo.saveAnswer(ctx.instituteId, attemptId, paperQuestionId, normalized)
      : await repo.clearAnswer(ctx.instituteId, attemptId, paperQuestionId);
    return { paperQuestionId, answer: normalized, savedAt: saved.savedAt, deadlineAt: attempt.deadlineAt };
  });

/** Submits and grades the attempt. The score is not shown to the student until results are published. */
export const submitAttempt = (ctx, attemptId) =>
  withTenantContext(ctx, async () => {
    const attempt = await lockOwnAttempt(ctx, attemptId);
    if (attempt.status === 'IN_PROGRESS') {
      await closeAttempt(ctx.instituteId, attempt, { auto: isExpired(attempt), enteredBy: studentEntry(ctx.userId) });
      await audit(ctx, 'EXAM_ATTEMPT_SUBMITTED', 'exam_attempt', attemptId, { paperId: attempt.paperId });
    }
    return attemptView(ctx.instituteId, await repo.findAttempt(ctx.instituteId, attemptId));
  });

export const listMyResults = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await currentStudent(ctx);
    return repo.publishedResultsForStudent(ctx.instituteId, student.id);
  });
