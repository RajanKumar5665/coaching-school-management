import { queryOne, queryRows } from '../../database/query.js';
import { inBatchSql } from '../student/batch-enrollment.repository.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

// Tenant store. RLS: institute policy plus branch scope (from the section or batch, then from the homework).

const GROUP_LABEL = `COALESCE(st.name || ' – ' || sec.name, co.name || ' – ' || ba.name)`;

// Active students of the homework's section or batch.
const GROUP_STUDENTS = `
  SELECT count(*)::int FROM edu.students s
   WHERE s.institute_id = h.institute_id AND s.deleted_at IS NULL AND s.status = 'ACTIVE'
     AND (s.section_id = h.section_id OR ${inBatchSql('s', 'h.batch_id')})`;

const HOMEWORK_SELECT = `
  SELECT h.id, h.section_id AS "sectionId", h.batch_id AS "batchId", ${GROUP_LABEL} AS "groupName",
         h.subject_id AS "subjectId", sub.name AS "subjectName", h.kind, h.title, h.instructions,
         to_char(h.assigned_on, 'YYYY-MM-DD') AS "assignedOn", h.due_at AS "dueAt",
         h.max_marks::float8 AS "maxMarks", h.allow_late AS "allowLate", h.status,
         h.created_by_member_id AS "createdByMemberId", h.version, h.created_at AS "createdAt",
         (${GROUP_STUDENTS}) AS "studentCount",
         (SELECT count(*)::int FROM edu.homework_submissions x
           WHERE x.institute_id = h.institute_id AND x.homework_id = h.id) AS "submittedCount",
         (SELECT count(*)::int FROM edu.homework_submissions x
           WHERE x.institute_id = h.institute_id AND x.homework_id = h.id AND x.status = 'SUBMITTED') AS "toReviewCount"
    FROM edu.homework h
    JOIN edu.subjects sub ON sub.institute_id = h.institute_id AND sub.id = h.subject_id
    LEFT JOIN edu.sections sec ON sec.institute_id = h.institute_id AND sec.id = h.section_id
    LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
    LEFT JOIN edu.batches ba ON ba.institute_id = h.institute_id AND ba.id = h.batch_id
    LEFT JOIN edu.courses co ON co.institute_id = ba.institute_id AND co.id = ba.course_id`;

const SUBMISSION_SELECT = `
  SELECT x.id, x.homework_id AS "homeworkId", x.student_id AS "studentId", x.status, x.answer_text AS "answerText",
         x.submitted_at AS "submittedAt", x.is_late AS "isLate", x.recorded_by AS "recordedBy",
         x.marks::float8 AS marks, x.feedback, x.reviewed_at AS "reviewedAt", x.version
    FROM edu.homework_submissions x`;

const FILE_SELECT = `
  SELECT f.id, f.homework_id AS "homeworkId", f.submission_id AS "submissionId", f.file_name AS "fileName",
         f.content_type AS "contentType", f.size_bytes AS "sizeBytes", f.version, f.created_at AS "createdAt"
    FROM edu.homework_files f`;

const SORTS = { dueAt: 'h.due_at', createdAt: 'h.created_at', title: 'lower(h.title)' };

class HomeworkRepository {
  /**
   * Homework list. `scope` limits non-managers to their sections and batches (null means every group);
   * `due` is UPCOMING (deadline ahead) or PAST.
   */
  async paginate(instituteId, query, scope) {
    const { page, limit, offset } = normalizePagination(query);
    const params = [
      instituteId,
      query.sectionId ?? null,
      query.batchId ?? null,
      query.subjectId ?? null,
      query.status ?? null,
      query.createdByMemberId ?? null,
      query.due ?? null,
      scope ? scope.sectionIds : null,
      scope ? scope.batchIds : null,
    ];
    const where = `
      WHERE h.institute_id = $1 AND h.deleted_at IS NULL
        AND ($2::uuid IS NULL OR h.section_id = $2) AND ($3::uuid IS NULL OR h.batch_id = $3)
        AND ($4::uuid IS NULL OR h.subject_id = $4) AND ($5::text IS NULL OR h.status = $5)
        AND ($6::uuid IS NULL OR h.created_by_member_id = $6)
        AND ($7::text IS NULL OR ($7 = 'UPCOMING' AND h.due_at >= now()) OR ($7 = 'PAST' AND h.due_at < now()))
        AND ($8::uuid[] IS NULL OR h.section_id = ANY ($8::uuid[]) OR h.batch_id = ANY ($9::uuid[]))`;
    const direction = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const [rows, total] = await Promise.all([
      queryRows(
        `${HOMEWORK_SELECT} ${where}
          ORDER BY ${SORTS[query.sortBy] ?? SORTS.dueAt} ${direction}, h.id
          LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      queryOne(`SELECT count(*)::int AS total FROM edu.homework h ${where}`, params),
    ]);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  findById(instituteId, id) {
    return queryOne(`${HOMEWORK_SELECT} WHERE h.institute_id = $1 AND h.id = $2 AND h.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  /** Row lock before changes that depend on the current state (submissions, reviews, edits). */
  lock(instituteId, id) {
    return queryOne(
      `SELECT id, version, status, due_at AS "dueAt", allow_late AS "allowLate", max_marks::float8 AS "maxMarks"
         FROM edu.homework WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [instituteId, id],
    );
  }

  insert(instituteId, values, { memberId, createdBy, assignedOn }) {
    return queryOne(
      `INSERT INTO edu.homework
         (institute_id, section_id, batch_id, subject_id, kind, title, instructions, assigned_on, due_at,
          max_marks, allow_late, created_by_member_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [
        instituteId,
        values.sectionId ?? null,
        values.batchId ?? null,
        values.subjectId,
        values.kind,
        values.title,
        values.instructions || null,
        assignedOn,
        values.dueAt,
        values.maxMarks ?? null,
        values.allowLate ?? false,
        memberId,
        createdBy,
      ],
    );
  }

  update(instituteId, id, version, values) {
    return queryOne(
      `UPDATE edu.homework
          SET kind = $4, title = $5, instructions = $6, due_at = $7, max_marks = $8, allow_late = $9, status = $10,
              version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [
        instituteId,
        id,
        version,
        values.kind,
        values.title,
        values.instructions,
        values.dueAt,
        values.maxMarks,
        values.allowLate,
        values.status,
      ],
    );
  }

  archive(instituteId, id, version) {
    return queryOne(
      `UPDATE edu.homework SET deleted_at = now(), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, id, version],
    );
  }

  highestMarks(instituteId, homeworkId) {
    return queryOne(
      `SELECT max(marks)::float8 AS marks FROM edu.homework_submissions WHERE institute_id = $1 AND homework_id = $2`,
      [instituteId, homeworkId],
    );
  }

  // Submissions ---------------------------------------------------------------

  /**
   * One row per student of the class: active students of the section or batch, plus anyone who already
   * submitted and has since left it. `state` is SUBMITTED, REVIEWED, RETURNED, PENDING (deadline ahead) or
   * MISSING (deadline passed without a submission).
   */
  roster(instituteId, homework) {
    return queryRows(
      `SELECT s.id AS "studentId", s.full_name AS "fullName", s.student_code AS "studentCode",
              s.roll_number AS "rollNumber", x.id AS "submissionId",
              COALESCE(x.status, CASE WHEN $4::timestamptz >= now() THEN 'PENDING' ELSE 'MISSING' END) AS state,
              x.submitted_at AS "submittedAt", x.is_late AS "isLate", x.answer_text AS "answerText",
              x.marks::float8 AS marks, x.feedback, x.reviewed_at AS "reviewedAt", x.version,
              (SELECT count(*)::int FROM edu.homework_files f
                WHERE f.institute_id = x.institute_id AND f.submission_id = x.id AND f.deleted_at IS NULL) AS "fileCount"
         FROM edu.students s
         LEFT JOIN edu.homework_submissions x
           ON x.institute_id = s.institute_id AND x.student_id = s.id AND x.homework_id = $5
        WHERE s.institute_id = $1 AND s.deleted_at IS NULL
          AND (x.id IS NOT NULL
               OR (s.status = 'ACTIVE' AND (s.section_id = $2 OR ${inBatchSql('s', '$3::uuid')})))
        ORDER BY s.roll_number NULLS LAST, s.full_name`,
      [instituteId, homework.sectionId, homework.batchId, homework.dueAt, homework.id],
    );
  }

  findSubmission(instituteId, homeworkId, studentId) {
    return queryOne(`${SUBMISSION_SELECT} WHERE x.institute_id = $1 AND x.homework_id = $2 AND x.student_id = $3`, [
      instituteId,
      homeworkId,
      studentId,
    ]);
  }

  insertSubmission(instituteId, { homeworkId, studentId, answerText, isLate, recordedBy }) {
    return queryOne(
      `INSERT INTO edu.homework_submissions (institute_id, homework_id, student_id, answer_text, is_late, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [instituteId, homeworkId, studentId, answerText || null, isLate, recordedBy],
    );
  }

  /** Updates the answer, or hands in again after "returned for redo" (back to SUBMITTED). */
  resubmit(instituteId, id, version, { answerText, isLate, recordedBy, again }) {
    return queryOne(
      `UPDATE edu.homework_submissions
          SET answer_text = $4, recorded_by = $5, status = 'SUBMITTED', version = version + 1,
              is_late = CASE WHEN $6 THEN $7 ELSE is_late END,
              submitted_at = CASE WHEN $6 THEN now() ELSE submitted_at END
        WHERE institute_id = $1 AND id = $2 AND version = $3
        RETURNING id`,
      [instituteId, id, version, answerText || null, recordedBy, again, isLate],
    );
  }

  review(instituteId, id, version, { status, marks, feedback, reviewedBy }) {
    return queryOne(
      `UPDATE edu.homework_submissions
          SET status = $4, marks = $5, feedback = $6, reviewed_at = now(), reviewed_by = $7, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3
        RETURNING id`,
      [instituteId, id, version, status, marks, feedback, reviewedBy],
    );
  }

  // Files -----------------------------------------------------------------------

  listFiles(instituteId, homeworkId, submissionId = null) {
    return queryRows(
      `${FILE_SELECT}
        WHERE f.institute_id = $1 AND f.homework_id = $2 AND f.submission_id IS NOT DISTINCT FROM $3
          AND f.deleted_at IS NULL
        ORDER BY f.created_at`,
      [instituteId, homeworkId, submissionId],
    );
  }

  countFiles(instituteId, homeworkId, submissionId = null) {
    return queryOne(
      `SELECT count(*)::int AS count FROM edu.homework_files
        WHERE institute_id = $1 AND homework_id = $2 AND submission_id IS NOT DISTINCT FROM $3 AND deleted_at IS NULL`,
      [instituteId, homeworkId, submissionId],
    );
  }

  findFile(instituteId, homeworkId, fileId) {
    return queryOne(
      `SELECT f.id, f.submission_id AS "submissionId", f.file_name AS "fileName", f.storage_key AS "storageKey",
              f.content_type AS "contentType", f.version
         FROM edu.homework_files f
        WHERE f.institute_id = $1 AND f.homework_id = $2 AND f.id = $3 AND f.deleted_at IS NULL`,
      [instituteId, homeworkId, fileId],
    );
  }

  insertFile(instituteId, values) {
    return queryOne(
      `INSERT INTO edu.homework_files
         (institute_id, homework_id, submission_id, file_name, storage_key, content_type, size_bytes, sha256, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        instituteId,
        values.homeworkId,
        values.submissionId ?? null,
        values.fileName,
        values.storageKey,
        values.contentType,
        values.sizeBytes,
        values.sha256,
        values.uploadedBy,
      ],
    );
  }

  archiveFile(instituteId, id, version) {
    return queryOne(
      `UPDATE edu.homework_files SET deleted_at = now(), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, id, version],
    );
  }

  // Student portal --------------------------------------------------------------

  /**
   * Homework of the student's section or batches (main and extra), with the student's own submission state.
   * `due`: UPCOMING (deadline ahead and open), PAST, or null for all.
   */
  async paginateForStudent(instituteId, { studentId, sectionId, batchIds, due = null, page: p, limit: l }) {
    const { page, limit, offset } = normalizePagination({ page: p, limit: l });
    const params = [instituteId, studentId, sectionId ?? null, batchIds, due];
    const where = `
      WHERE h.institute_id = $1 AND h.deleted_at IS NULL
        AND (h.section_id = $3 OR h.batch_id = ANY ($4::uuid[])
             OR EXISTS (SELECT 1 FROM edu.homework_submissions y
                         WHERE y.institute_id = h.institute_id AND y.homework_id = h.id AND y.student_id = $2))
        AND ($5::text IS NULL OR ($5 = 'UPCOMING' AND h.due_at >= now() AND h.status = 'OPEN')
             OR ($5 = 'PAST' AND (h.due_at < now() OR h.status <> 'OPEN')))`;
    const [rows, total] = await Promise.all([
      queryRows(
        `SELECT h.id, ${GROUP_LABEL} AS "groupName", h.subject_id AS "subjectId", sub.name AS "subjectName", h.kind,
                h.title, to_char(h.assigned_on, 'YYYY-MM-DD') AS "assignedOn", h.due_at AS "dueAt",
                h.max_marks::float8 AS "maxMarks", h.allow_late AS "allowLate", h.status,
                COALESCE(x.status, CASE WHEN h.due_at >= now() THEN 'PENDING' ELSE 'MISSING' END) AS "myState",
                x.submitted_at AS "submittedAt", x.is_late AS "isLate", x.marks::float8 AS marks
           FROM edu.homework h
           JOIN edu.subjects sub ON sub.institute_id = h.institute_id AND sub.id = h.subject_id
           LEFT JOIN edu.sections sec ON sec.institute_id = h.institute_id AND sec.id = h.section_id
           LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
           LEFT JOIN edu.batches ba ON ba.institute_id = h.institute_id AND ba.id = h.batch_id
           LEFT JOIN edu.courses co ON co.institute_id = ba.institute_id AND co.id = ba.course_id
           LEFT JOIN edu.homework_submissions x
             ON x.institute_id = h.institute_id AND x.homework_id = h.id AND x.student_id = $2
          ${where}
          ORDER BY (h.status = 'OPEN' AND h.due_at >= now()) DESC,
                   CASE WHEN h.status = 'OPEN' AND h.due_at >= now() THEN h.due_at END ASC,
                   h.due_at DESC, h.id
          LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      queryOne(`SELECT count(*)::int AS total FROM edu.homework h ${where}`, params),
    ]);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  // Dashboard -------------------------------------------------------------------

  /** Open homework, deadlines in the next 7 days and submissions waiting for review. */
  summary(instituteId, scope, createdByMemberId) {
    return queryOne(
      `SELECT count(*) FILTER (WHERE h.status = 'OPEN')::int AS open,
              count(*) FILTER (WHERE h.status = 'OPEN' AND h.due_at >= now() AND h.due_at < now() + interval '7 days')::int AS "dueThisWeek",
              COALESCE(sum((SELECT count(*) FROM edu.homework_submissions x
                             WHERE x.institute_id = h.institute_id AND x.homework_id = h.id AND x.status = 'SUBMITTED')), 0)::int
                AS "toReview"
         FROM edu.homework h
        WHERE h.institute_id = $1 AND h.deleted_at IS NULL
          AND ($2::uuid IS NULL OR h.created_by_member_id = $2)
          AND ($3::uuid[] IS NULL OR h.section_id = ANY ($3::uuid[]) OR h.batch_id = ANY ($4::uuid[]))`,
      [instituteId, createdByMemberId, scope ? scope.sectionIds : null, scope ? scope.batchIds : null],
    );
  }
}

export const homeworkRepository = new HomeworkRepository();
