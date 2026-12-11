import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { inAnyBatchSql } from '../student/batch-enrollment.repository.js';

// Tenant store. Questions take the branch of their subject; paper questions, attempts and answers that of
// their paper or exam.

const QUESTION_SELECT = `
  SELECT q.id, q.subject_id AS "subjectId", sub.name AS "subjectName", q.question_type AS "questionType",
         q.text, q.options, q.answer, q.explanation, q.marks::float8 AS marks,
         q.negative_marks::float8 AS "negativeMarks", q.difficulty, q.topic, q.is_active AS "isActive",
         q.version, q.created_at AS "createdAt",
         (SELECT count(*)::int FROM edu.exam_paper_questions pq
           WHERE pq.institute_id = q.institute_id AND pq.question_id = q.id) AS "usedIn"
    FROM edu.questions q
    JOIN edu.subjects sub ON sub.institute_id = q.institute_id AND sub.id = q.subject_id`;

const PAPER_QUESTION_SELECT = `
  SELECT pq.id, pq.question_id AS "questionId", pq.position, pq.question_type AS "questionType", pq.text,
         pq.options, pq.answer, pq.explanation, pq.marks::float8 AS marks,
         pq.negative_marks::float8 AS "negativeMarks"
    FROM edu.exam_paper_questions pq`;

const ATTEMPT_SELECT = `
  SELECT a.id, a.exam_id AS "examId", a.paper_id AS "paperId", a.student_id AS "studentId",
         a.question_order AS "questionOrder", a.started_at AS "startedAt", a.deadline_at AS "deadlineAt",
         a.status, a.submitted_at AS "submittedAt", a.auto_submitted AS "autoSubmitted",
         a.score::float8 AS score, a.correct_count AS "correctCount", a.wrong_count AS "wrongCount",
         a.unanswered, a.version
    FROM edu.exam_attempts a`;

// Same rule as examination.repository IN_EXAM: active students of the class's sections or the course's batches.
const IN_EXAM = (s, e) => `(
  ${s}.institute_id = ${e}.institute_id AND ${s}.deleted_at IS NULL AND ${s}.status = 'ACTIVE'
  AND ((${e}.standard_id IS NOT NULL AND ${s}.standard_id = ${e}.standard_id AND ${s}.section_id IS NOT NULL)
    OR (${e}.course_id IS NOT NULL AND ${inAnyBatchSql(
      s,
      `ARRAY(SELECT b.id FROM edu.batches b WHERE b.institute_id = ${e}.institute_id AND b.deleted_at IS NULL
         AND (b.id = ${e}.batch_id OR (${e}.batch_id IS NULL AND b.course_id = ${e}.course_id)))`,
    )})))`;

class OnlineExamRepository {
  // Question bank -------------------------------------------------------------------------------

  async paginateQuestions(instituteId, query) {
    const { page, limit, offset } = normalizePagination(query);
    const params = [
      instituteId,
      query.subjectId ?? null,
      query.questionType ?? null,
      query.difficulty ?? null,
      query.search ? `%${query.search.toLowerCase()}%` : null,
      query.includeInactive ? null : true,
    ];
    const where = `
      WHERE q.institute_id = $1 AND ($2::uuid IS NULL OR q.subject_id = $2)
        AND ($3::text IS NULL OR q.question_type = $3) AND ($4::text IS NULL OR q.difficulty = $4)
        AND ($5::text IS NULL OR lower(q.text) LIKE $5 OR lower(q.topic) LIKE $5)
        AND ($6::boolean IS NULL OR q.is_active = $6)`;
    const rows = await queryRows(
      `${QUESTION_SELECT} ${where} ORDER BY q.created_at DESC, q.id LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const total = await queryOne(`SELECT count(*)::int AS total FROM edu.questions q ${where}`, params);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  findQuestion(instituteId, id) {
    return queryOne(`${QUESTION_SELECT} WHERE q.institute_id = $1 AND q.id = $2`, [instituteId, id]);
  }

  insertQuestion(instituteId, v, memberId) {
    return queryOne(
      `INSERT INTO edu.questions
         (institute_id, subject_id, question_type, text, options, answer, explanation, marks, negative_marks,
          difficulty, topic, created_by_member_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        instituteId,
        v.subjectId,
        v.questionType,
        v.text,
        JSON.stringify(v.options),
        JSON.stringify(v.answer),
        v.explanation || null,
        v.marks,
        v.negativeMarks,
        v.difficulty,
        v.topic || null,
        memberId,
      ],
    );
  }

  updateQuestion(instituteId, id, version, v) {
    return queryOne(
      `UPDATE edu.questions
          SET text = $4, options = $5, answer = $6, explanation = $7, marks = $8, negative_marks = $9,
              difficulty = $10, topic = $11, is_active = $12, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING id`,
      [
        instituteId,
        id,
        version,
        v.text,
        JSON.stringify(v.options),
        JSON.stringify(v.answer),
        v.explanation || null,
        v.marks,
        v.negativeMarks,
        v.difficulty,
        v.topic || null,
        v.isActive,
      ],
    );
  }

  // Paper questions -----------------------------------------------------------------------------

  listPaperQuestions(instituteId, paperId) {
    return queryRows(`${PAPER_QUESTION_SELECT} WHERE pq.institute_id = $1 AND pq.paper_id = $2 ORDER BY pq.position`, [
      instituteId,
      paperId,
    ]);
  }

  /** Copies active bank questions of the subject onto the paper after its last position. */
  addPaperQuestions(instituteId, paperId, subjectId, questionIds) {
    return queryRows(
      `INSERT INTO edu.exam_paper_questions
         (institute_id, paper_id, question_id, position, question_type, text, options, answer, explanation,
          marks, negative_marks)
       SELECT $1, $2, q.id,
              (SELECT COALESCE(max(position), 0) FROM edu.exam_paper_questions
                WHERE institute_id = $1 AND paper_id = $2) + row_number() OVER (ORDER BY o.ord),
              q.question_type, q.text, q.options, q.answer, q.explanation, q.marks, q.negative_marks
         FROM unnest($4::uuid[]) WITH ORDINALITY AS o(id, ord)
         JOIN edu.questions q ON q.institute_id = $1 AND q.id = o.id
        WHERE q.subject_id = $3 AND q.is_active
       ON CONFLICT (institute_id, paper_id, question_id) DO NOTHING
       RETURNING id`,
      [instituteId, paperId, subjectId, questionIds],
    );
  }

  removePaperQuestion(instituteId, paperId, paperQuestionId) {
    return queryOne(
      `DELETE FROM edu.exam_paper_questions WHERE institute_id = $1 AND paper_id = $2 AND id = $3 RETURNING id`,
      [instituteId, paperId, paperQuestionId],
    );
  }

  /** Renumbers positions 1..n after a removal. */
  renumber(instituteId, paperId) {
    return queryRows(
      `UPDATE edu.exam_paper_questions pq SET position = o.n
         FROM (SELECT id, row_number() OVER (ORDER BY position)::int AS n FROM edu.exam_paper_questions
                WHERE institute_id = $1 AND paper_id = $2) o
        WHERE pq.institute_id = $1 AND pq.id = o.id AND pq.position <> o.n RETURNING pq.id`,
      [instituteId, paperId],
    );
  }

  /** How many of the ids are active bank questions of the subject. */
  async countFitting(instituteId, subjectId, questionIds) {
    const row = await queryOne(
      `SELECT count(*)::int AS n FROM edu.questions
        WHERE institute_id = $1 AND subject_id = $2 AND is_active AND id = ANY($3::uuid[])`,
      [instituteId, subjectId, questionIds],
    );
    return row.n;
  }

  /**
   * An online paper's maximum is the total of its questions. Pass marks above a smaller new total are
   * lowered to it.
   */
  syncPaperMax(instituteId, paperId) {
    return queryOne(
      `WITH t AS (SELECT COALESCE(sum(marks), 0) AS total FROM edu.exam_paper_questions
                  WHERE institute_id = $1 AND paper_id = $2)
       UPDATE edu.exam_papers p
          SET max_marks = t.total, pass_marks = LEAST(p.pass_marks, t.total), version = p.version + 1
         FROM t
        WHERE p.institute_id = $1 AND p.id = $2 AND t.total > 0
          AND (p.max_marks <> t.total OR p.pass_marks > t.total)
        RETURNING p.max_marks::float8 AS "maxMarks", p.pass_marks::float8 AS "passMarks"`,
      [instituteId, paperId],
    );
  }

  // Attempts ------------------------------------------------------------------------------------

  /** The paper with its exam, locked: starting and finishing attempts depend on its window and status. */
  lockPaper(instituteId, paperId) {
    return queryOne(
      `SELECT p.id, p.exam_id AS "examId", p.subject_id AS "subjectId", p.mode, p.max_marks::float8 AS "maxMarks",
              p.duration_minutes AS "durationMinutes", p.opens_at AS "opensAt", p.closes_at AS "closesAt",
              p.shuffle_questions AS "shuffleQuestions", e.status AS "examStatus", clock_timestamp() AS now
         FROM edu.exam_papers p
         JOIN edu.exams e ON e.institute_id = p.institute_id AND e.id = p.exam_id AND e.deleted_at IS NULL
        WHERE p.institute_id = $1 AND p.id = $2
          FOR UPDATE OF p`,
      [instituteId, paperId],
    );
  }

  /** Whether the student sits the exam of this paper (active, in its class or course). */
  async studentInPaper(instituteId, paperId, studentId) {
    const row = await queryOne(
      `SELECT EXISTS (
         SELECT 1 FROM edu.exam_papers p
           JOIN edu.exams e ON e.institute_id = p.institute_id AND e.id = p.exam_id
           JOIN edu.students s ON s.id = $3 AND ${IN_EXAM('s', 'e')}
          WHERE p.institute_id = $1 AND p.id = $2) AS ok`,
      [instituteId, paperId, studentId],
    );
    return row.ok;
  }

  /** Online papers of exams open for marks entry that the student sits, with their attempt if any. */
  papersForStudent(instituteId, studentId) {
    return queryRows(
      `SELECT p.id AS "paperId", e.id AS "examId", e.name AS "examName", sub.name AS "subjectName",
              p.duration_minutes AS "durationMinutes", p.opens_at AS "opensAt", p.closes_at AS "closesAt",
              p.max_marks::float8 AS "maxMarks",
              (SELECT count(*)::int FROM edu.exam_paper_questions q
                WHERE q.institute_id = p.institute_id AND q.paper_id = p.id) AS "questionCount",
              a.id AS "attemptId", a.status AS "attemptStatus", a.deadline_at AS "deadlineAt",
              a.submitted_at AS "submittedAt"
         FROM edu.students s
         JOIN edu.exams e ON e.institute_id = s.institute_id AND e.deleted_at IS NULL AND e.status = 'MARKS_ENTRY'
         JOIN edu.exam_papers p ON p.institute_id = e.institute_id AND p.exam_id = e.id AND p.mode = 'ONLINE'
         JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
         LEFT JOIN edu.exam_attempts a ON a.institute_id = p.institute_id AND a.paper_id = p.id AND a.student_id = s.id
        WHERE s.institute_id = $1 AND s.id = $2 AND ${IN_EXAM('s', 'e')}
        ORDER BY p.opens_at, sub.name`,
      [instituteId, studentId],
    );
  }

  /** The deadline is the server's: the earlier of now + duration and the window's close. */
  insertAttempt(instituteId, { examId, paperId, studentId, questionOrder, durationMinutes, closesAt, ipAddress }) {
    return queryOne(
      `INSERT INTO edu.exam_attempts
         (institute_id, exam_id, paper_id, student_id, question_order, started_at, deadline_at, ip_address)
       VALUES ($1, $2, $3, $4, $5::uuid[], clock_timestamp(),
               LEAST(clock_timestamp() + make_interval(mins => $6::int), $7::timestamptz), $8)
       ON CONFLICT (institute_id, paper_id, student_id) DO NOTHING
       RETURNING id`,
      [instituteId, examId, paperId, studentId, questionOrder, durationMinutes, closesAt, ipAddress ?? null],
    );
  }

  /** Exam and subject names and the window of a paper, for the student's test screen. */
  paperHeader(instituteId, paperId) {
    return queryOne(
      `SELECT p.id, p.exam_id AS "examId", e.name AS "examName", sub.name AS "subjectName",
              p.duration_minutes AS "durationMinutes", p.closes_at AS "closesAt", p.max_marks::float8 AS "maxMarks",
              e.status AS "examStatus"
         FROM edu.exam_papers p
         JOIN edu.exams e ON e.institute_id = p.institute_id AND e.id = p.exam_id
         JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
        WHERE p.institute_id = $1 AND p.id = $2`,
      [instituteId, paperId],
    );
  }

  findAttempt(instituteId, attemptId) {
    return queryOne(`${ATTEMPT_SELECT} WHERE a.institute_id = $1 AND a.id = $2`, [instituteId, attemptId]);
  }

  findAttemptFor(instituteId, paperId, studentId) {
    return queryOne(`${ATTEMPT_SELECT} WHERE a.institute_id = $1 AND a.paper_id = $2 AND a.student_id = $3`, [
      instituteId,
      paperId,
      studentId,
    ]);
  }

  lockAttempt(instituteId, attemptId) {
    return queryOne(`${ATTEMPT_SELECT} WHERE a.institute_id = $1 AND a.id = $2 FOR UPDATE`, [instituteId, attemptId]);
  }

  listAnswers(instituteId, attemptId) {
    return queryRows(
      `SELECT paper_question_id AS "paperQuestionId", answer, saved_at AS "savedAt"
         FROM edu.exam_attempt_answers WHERE institute_id = $1 AND attempt_id = $2`,
      [instituteId, attemptId],
    );
  }

  saveAnswer(instituteId, attemptId, paperQuestionId, answer) {
    return queryOne(
      `INSERT INTO edu.exam_attempt_answers (institute_id, attempt_id, paper_question_id, answer)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (institute_id, attempt_id, paper_question_id) DO UPDATE SET answer = EXCLUDED.answer
       RETURNING saved_at AS "savedAt"`,
      [instituteId, attemptId, paperQuestionId, JSON.stringify(answer)],
    );
  }

  clearAnswer(instituteId, attemptId, paperQuestionId) {
    // Deleting needs no grant: an empty object marks "no answer" and passes the same deadline guard.
    return this.saveAnswer(instituteId, attemptId, paperQuestionId, {});
  }

  finishAttempt(instituteId, attemptId, { score, correct, wrong, unanswered, auto }) {
    return queryOne(
      `UPDATE edu.exam_attempts
          SET status = 'SUBMITTED', submitted_at = LEAST(clock_timestamp(), deadline_at), auto_submitted = $3,
              score = $4, correct_count = $5, wrong_count = $6, unanswered = $7, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND status = 'IN_PROGRESS'
        RETURNING id`,
      [instituteId, attemptId, auto, score, correct, wrong, unanswered],
    );
  }

  /** Attempts still in progress past their deadline (one paper, or all of an institute). */
  expiredAttempts(instituteId, paperId = null) {
    return queryRows(
      `SELECT id FROM edu.exam_attempts
        WHERE institute_id = $1 AND status = 'IN_PROGRESS' AND deadline_at < clock_timestamp()
          AND ($2::uuid IS NULL OR paper_id = $2)`,
      [instituteId, paperId],
    );
  }

  inProgressCount(instituteId, paperId) {
    return queryOne(
      `SELECT count(*)::int AS n FROM edu.exam_attempts
        WHERE institute_id = $1 AND paper_id = $2 AND status = 'IN_PROGRESS'`,
      [instituteId, paperId],
    );
  }

  /** The graded score becomes the student's marks for the paper (marks entry must be open). */
  upsertOnlineMarks(instituteId, examId, paperId, studentId, marks, enteredBy) {
    return queryOne(
      `INSERT INTO edu.exam_marks (institute_id, exam_id, paper_id, student_id, marks, is_absent, remarks, entered_by)
       VALUES ($1, $2, $3, $4, $5, false, 'Online test', $6)
       ON CONFLICT (institute_id, paper_id, student_id)
       DO UPDATE SET marks = EXCLUDED.marks, is_absent = false, remarks = EXCLUDED.remarks,
                     entered_by = EXCLUDED.entered_by, version = edu.exam_marks.version + 1
       RETURNING id`,
      [instituteId, examId, paperId, studentId, marks, enteredBy],
    );
  }

  /** Students of the exam who never started an online paper are marked absent in it. */
  markNonAttemptersAbsent(instituteId, examId, paperId, enteredBy) {
    return queryRows(
      `INSERT INTO edu.exam_marks (institute_id, exam_id, paper_id, student_id, marks, is_absent, remarks, entered_by)
       SELECT e.institute_id, e.id, $3, s.id, NULL, true, 'Did not take the online test', $4
         FROM edu.exams e
         JOIN edu.students s ON ${IN_EXAM('s', 'e')}
        WHERE e.institute_id = $1 AND e.id = $2
          AND NOT EXISTS (SELECT 1 FROM edu.exam_attempts a
                           WHERE a.institute_id = e.institute_id AND a.paper_id = $3 AND a.student_id = s.id)
       ON CONFLICT (institute_id, paper_id, student_id) DO NOTHING
       RETURNING student_id`,
      [instituteId, examId, paperId, enteredBy],
    );
  }

  /** Staff view of a paper's attempts. */
  attemptsForPaper(instituteId, paperId) {
    return queryRows(
      `SELECT a.id, a.student_id AS "studentId", s.full_name AS "studentName", s.student_code AS "studentCode",
              a.started_at AS "startedAt", a.deadline_at AS "deadlineAt", a.status, a.submitted_at AS "submittedAt",
              a.auto_submitted AS "autoSubmitted", a.score::float8 AS score, a.correct_count AS "correctCount",
              a.wrong_count AS "wrongCount", a.unanswered,
              (SELECT count(*)::int FROM edu.exam_attempt_answers x
                WHERE x.institute_id = a.institute_id AND x.attempt_id = a.id AND x.answer <> '{}'::jsonb)
                AS answered
         FROM edu.exam_attempts a
         JOIN edu.students s ON s.institute_id = a.institute_id AND s.id = a.student_id
        WHERE a.institute_id = $1 AND a.paper_id = $2
        ORDER BY a.started_at`,
      [instituteId, paperId],
    );
  }

  // Student accounts ----------------------------------------------------------------------------

  /** The student record linked to a signed-in user. */
  studentForUser(instituteId, userId) {
    return queryOne(
      `SELECT id, full_name AS "fullName", student_code AS "studentCode", status
         FROM edu.students WHERE institute_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [instituteId, userId],
    );
  }

  /** Current published results of one student. */
  publishedResultsForStudent(instituteId, studentId) {
    return queryRows(
      `SELECT r.exam_id AS "examId", e.name AS "examName", e.exam_type AS "examType",
              to_char(e.starts_on, 'YYYY-MM-DD') AS "startsOn", r.total_marks::float8 AS "totalMarks",
              r.max_total::float8 AS "maxTotal", r.percentage::float8 AS percentage, r.grade, r.outcome, r.rank,
              r.subjects, r.verification_code AS "verificationCode", r.published_at AS "publishedAt"
         FROM edu.exam_results r
         JOIN edu.exams e ON e.institute_id = r.institute_id AND e.id = r.exam_id AND e.status = 'PUBLISHED'
        WHERE r.institute_id = $1 AND r.student_id = $2 AND r.superseded_at IS NULL
        ORDER BY e.starts_on DESC`,
      [instituteId, studentId],
    );
  }
}

export const onlineExamRepository = new OnlineExamRepository();
