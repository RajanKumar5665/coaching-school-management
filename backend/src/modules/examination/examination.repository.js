import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { inAnyBatchSql, inBatchSql } from '../student/batch-enrollment.repository.js';

// Tenant store. RLS: institute policy plus branch scope (exams take the branch of their class or course;
// papers, marks and results take the exam's).

// Batches an exam covers: its one batch, or every batch of its course.
const EXAM_BATCHES = (e) =>
  `ARRAY(SELECT b.id FROM edu.batches b
          WHERE b.institute_id = ${e}.institute_id AND b.deleted_at IS NULL
            AND (b.id = ${e}.batch_id OR (${e}.batch_id IS NULL AND b.course_id = ${e}.course_id)))`;

/**
 * Students an exam is for: active students in a section of its class (school), or in its batch or any
 * batch of its course (coaching, extra enrollments included). Marks sheets are per section or batch.
 */
const IN_EXAM = (s, e) => `(
  ${s}.institute_id = ${e}.institute_id AND ${s}.deleted_at IS NULL AND ${s}.status = 'ACTIVE'
  AND ((${e}.standard_id IS NOT NULL AND ${s}.standard_id = ${e}.standard_id AND ${s}.section_id IS NOT NULL)
    OR (${e}.course_id IS NOT NULL AND ${inAnyBatchSql(s, EXAM_BATCHES(e))})))`;

// The student is in the group (a section, or a batch) of the marks sheet.
const IN_GROUP = (s, sectionParam, batchParam) =>
  `((${sectionParam}::uuid IS NOT NULL AND ${s}.section_id = ${sectionParam})
    OR (${batchParam}::uuid IS NOT NULL AND ${inBatchSql(s, batchParam)}))`;

const TARGET_LABEL = `COALESCE(st.name, co.name || COALESCE(' – ' || ba.name, ''))`;

const EXAM_SELECT = `
  SELECT e.id, e.name, e.exam_type AS "examType", e.academic_session_id AS "academicSessionId",
         ses.name AS "academicSessionName", e.standard_id AS "standardId", e.course_id AS "courseId",
         e.batch_id AS "batchId", ${TARGET_LABEL} AS "targetName", e.grading_scale_id AS "gradingScaleId",
         gs.name AS "gradingScaleName", to_char(e.starts_on, 'YYYY-MM-DD') AS "startsOn",
         to_char(e.ends_on, 'YYYY-MM-DD') AS "endsOn", e.status, e.result_note AS "resultNote",
         e.publication_round AS "publicationRound", e.published_at AS "publishedAt",
         e.created_by_member_id AS "createdByMemberId", e.version, e.created_at AS "createdAt",
         (SELECT count(*)::int FROM edu.exam_papers p WHERE p.institute_id = e.institute_id AND p.exam_id = e.id)
           AS "paperCount",
         (SELECT count(*)::int FROM edu.students s WHERE ${IN_EXAM('s', 'e')}) AS "studentCount",
         (SELECT count(*)::int FROM edu.exam_marks m WHERE m.institute_id = e.institute_id AND m.exam_id = e.id)
           AS "marksEntered"
    FROM edu.exams e
    LEFT JOIN edu.academic_sessions ses ON ses.institute_id = e.institute_id AND ses.id = e.academic_session_id
    LEFT JOIN edu.standards st ON st.institute_id = e.institute_id AND st.id = e.standard_id
    LEFT JOIN edu.courses co ON co.institute_id = e.institute_id AND co.id = e.course_id
    LEFT JOIN edu.batches ba ON ba.institute_id = e.institute_id AND ba.id = e.batch_id
    LEFT JOIN edu.grading_scales gs ON gs.institute_id = e.institute_id AND gs.id = e.grading_scale_id`;

const PAPER_SELECT = `
  SELECT p.id, p.exam_id AS "examId", p.subject_id AS "subjectId", sub.name AS "subjectName",
         sub.code AS "subjectCode", to_char(p.exam_date, 'YYYY-MM-DD') AS "examDate",
         to_char(p.start_time, 'HH24:MI') AS "startTime", p.max_marks::float8 AS "maxMarks",
         p.pass_marks::float8 AS "passMarks", p.display_order AS "displayOrder", p.version,
         p.mode, p.duration_minutes AS "durationMinutes", p.opens_at AS "opensAt", p.closes_at AS "closesAt",
         p.shuffle_questions AS "shuffleQuestions",
         (SELECT count(*)::int FROM edu.exam_marks m WHERE m.institute_id = p.institute_id AND m.paper_id = p.id)
           AS "marksEntered",
         (SELECT count(*)::int FROM edu.exam_paper_questions q
           WHERE q.institute_id = p.institute_id AND q.paper_id = p.id) AS "questionCount",
         (SELECT COALESCE(sum(q.marks), 0)::float8 FROM edu.exam_paper_questions q
           WHERE q.institute_id = p.institute_id AND q.paper_id = p.id) AS "questionMarks",
         (SELECT count(*)::int FROM edu.exam_attempts a
           WHERE a.institute_id = p.institute_id AND a.paper_id = p.id) AS "attemptCount"
    FROM edu.exam_papers p
    JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id`;

const RESULT_SELECT = `
  SELECT r.id, r.exam_id AS "examId", r.student_id AS "studentId", r.round, r.student_name AS "studentName",
         r.student_code AS "studentCode", r.roll_number AS "rollNumber", r.class_label AS "classLabel",
         r.total_marks::float8 AS "totalMarks", r.max_total::float8 AS "maxTotal",
         r.percentage::float8 AS percentage, r.grade, r.outcome, r.rank, r.subjects,
         r.verification_code AS "verificationCode", r.published_at AS "publishedAt",
         r.superseded_at AS "supersededAt"
    FROM edu.exam_results r`;

const SORTS = { startsOn: 'e.starts_on', createdAt: 'e.created_at', name: 'lower(e.name)' };

// Grade for a percentage on the exam's scale (null without a scale).
const GRADE_FOR = (pct) => `(SELECT b.grade FROM edu.grading_scale_bands b
   WHERE b.institute_id = e.institute_id AND b.scale_id = e.grading_scale_id AND b.min_percent <= ${pct}
   ORDER BY b.min_percent DESC LIMIT 1)`;

class ExaminationRepository {
  // Grading scales ------------------------------------------------------------------------------

  listScales(instituteId) {
    return queryRows(
      `SELECT g.id, g.name, g.is_default AS "isDefault", g.version,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('grade', b.grade, 'minPercent', b.min_percent::float8,
                                  'gradePoint', b.grade_point::float8, 'remark', b.remark)
                                ORDER BY b.min_percent DESC)
                          FROM edu.grading_scale_bands b
                         WHERE b.institute_id = g.institute_id AND b.scale_id = g.id), '[]'::jsonb) AS bands,
              (SELECT count(*)::int FROM edu.exams e
                WHERE e.institute_id = g.institute_id AND e.grading_scale_id = g.id AND e.deleted_at IS NULL)
                AS "examCount"
         FROM edu.grading_scales g WHERE g.institute_id = $1
        ORDER BY g.is_default DESC, lower(g.name)`,
      [instituteId],
    );
  }

  async findScale(instituteId, id) {
    return (await this.listScales(instituteId)).find((s) => s.id === id) ?? null;
  }

  findDefaultScaleId(instituteId) {
    return queryOne(`SELECT id FROM edu.grading_scales WHERE institute_id = $1 AND is_default`, [instituteId]);
  }

  clearDefaultScale(instituteId) {
    return queryRows(
      `UPDATE edu.grading_scales SET is_default = false, version = version + 1
        WHERE institute_id = $1 AND is_default RETURNING id`,
      [instituteId],
    );
  }

  insertScale(instituteId, { name, isDefault }) {
    return queryOne(
      `INSERT INTO edu.grading_scales (institute_id, name, is_default) VALUES ($1, $2, $3) RETURNING id`,
      [instituteId, name, isDefault],
    );
  }

  updateScale(instituteId, id, version, { name, isDefault }) {
    return queryOne(
      `UPDATE edu.grading_scales
          SET name = COALESCE($4, name), is_default = COALESCE($5, is_default), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING id`,
      [instituteId, id, version, name ?? null, isDefault ?? null],
    );
  }

  async replaceBands(instituteId, scaleId, bands) {
    await queryRows(`DELETE FROM edu.grading_scale_bands WHERE institute_id = $1 AND scale_id = $2`, [
      instituteId,
      scaleId,
    ]);
    await queryRows(
      `INSERT INTO edu.grading_scale_bands (institute_id, scale_id, grade, min_percent, grade_point, remark)
       SELECT $1, $2, b.grade, b."minPercent", b."gradePoint", b.remark
         FROM jsonb_to_recordset($3::jsonb) AS b(grade TEXT, "minPercent" NUMERIC, "gradePoint" NUMERIC, remark TEXT)`,
      [instituteId, scaleId, JSON.stringify(bands)],
    );
  }

  // Exams ---------------------------------------------------------------------------------------

  /** `scope` (teachers without exam management) limits the list to exams of their sections and batches. */
  async paginate(instituteId, query, scope) {
    const { page, limit, offset } = normalizePagination(query);
    const params = [
      instituteId,
      query.status ?? null,
      query.standardId ?? null,
      query.courseId ?? null,
      query.academicSessionId ?? null,
      query.search ? `%${query.search.toLowerCase()}%` : null,
      scope ? scope.sectionIds : null,
      scope ? scope.batchIds : null,
    ];
    const where = `
      WHERE e.institute_id = $1 AND e.deleted_at IS NULL
        AND ($2::text IS NULL OR e.status = $2) AND ($3::uuid IS NULL OR e.standard_id = $3)
        AND ($4::uuid IS NULL OR e.course_id = $4) AND ($5::uuid IS NULL OR e.academic_session_id = $5)
        AND ($6::text IS NULL OR lower(e.name) LIKE $6)
        AND ($7::uuid[] IS NULL OR (e.status <> 'DRAFT' AND (
              EXISTS (SELECT 1 FROM edu.sections sec WHERE sec.institute_id = e.institute_id
                         AND sec.standard_id = e.standard_id AND sec.id = ANY ($7::uuid[]))
              OR ${EXAM_BATCHES('e')} && $8::uuid[])))`;
    const direction = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const rows = await queryRows(
      `${EXAM_SELECT} ${where}
        ORDER BY ${SORTS[query.sortBy] ?? SORTS.startsOn} ${direction}, e.id
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const total = await queryOne(`SELECT count(*)::int AS total FROM edu.exams e ${where}`, params);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  findById(instituteId, id) {
    return queryOne(`${EXAM_SELECT} WHERE e.institute_id = $1 AND e.id = $2 AND e.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  /** Row lock before any change that depends on the exam's status. */
  lock(instituteId, id) {
    return queryOne(
      `SELECT id, name, status, version, standard_id AS "standardId", course_id AS "courseId",
              batch_id AS "batchId", grading_scale_id AS "gradingScaleId", publication_round AS "publicationRound"
         FROM edu.exams WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [instituteId, id],
    );
  }

  insert(instituteId, v, memberId) {
    return queryOne(
      `INSERT INTO edu.exams
         (institute_id, academic_session_id, name, exam_type, standard_id, course_id, batch_id, grading_scale_id,
          starts_on, ends_on, result_note, created_by_member_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        instituteId,
        v.academicSessionId ?? null,
        v.name,
        v.examType,
        v.standardId ?? null,
        v.courseId ?? null,
        v.batchId ?? null,
        v.gradingScaleId ?? null,
        v.startsOn,
        v.endsOn,
        v.resultNote || null,
        memberId,
      ],
    );
  }

  /** Partial update; only the keys present change. */
  update(instituteId, id, version, changes) {
    const columns = {
      name: 'name',
      examType: 'exam_type',
      academicSessionId: 'academic_session_id',
      standardId: 'standard_id',
      courseId: 'course_id',
      batchId: 'batch_id',
      gradingScaleId: 'grading_scale_id',
      startsOn: 'starts_on',
      endsOn: 'ends_on',
      resultNote: 'result_note',
    };
    const sets = [];
    const params = [instituteId, id, version];
    for (const [key, column] of Object.entries(columns)) {
      if (!Object.hasOwn(changes, key)) continue;
      params.push(changes[key] === '' ? null : changes[key]);
      sets.push(`${column} = $${params.length}`);
    }
    return queryOne(
      `UPDATE edu.exams SET ${[...sets, 'version = version + 1'].join(', ')}
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`,
      params,
    );
  }

  setStatus(instituteId, id, status, extra = {}) {
    return queryOne(
      `UPDATE edu.exams
          SET status = $3, version = version + 1,
              publication_round = COALESCE($4, publication_round),
              published_at = CASE WHEN $3 = 'PUBLISHED' THEN now() ELSE NULL END,
              published_by = CASE WHEN $3 = 'PUBLISHED' THEN $5 ELSE NULL END
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL
        RETURNING version, published_at AS "publishedAt"`,
      [instituteId, id, status, extra.publicationRound ?? null, extra.publishedBy ?? null],
    );
  }

  softDelete(instituteId, id) {
    return queryOne(
      `UPDATE edu.exams SET deleted_at = now(), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
      [instituteId, id],
    );
  }

  batchCourseId(instituteId, batchId) {
    return queryOne(`SELECT course_id AS "courseId" FROM edu.batches WHERE institute_id = $1 AND id = $2`, [
      instituteId,
      batchId,
    ]);
  }

  scaleExists(instituteId, scaleId) {
    return queryOne(`SELECT id FROM edu.grading_scales WHERE institute_id = $1 AND id = $2`, [instituteId, scaleId]);
  }

  // Papers --------------------------------------------------------------------------------------

  listPapers(instituteId, examId) {
    return queryRows(
      `${PAPER_SELECT} WHERE p.institute_id = $1 AND p.exam_id = $2
        ORDER BY p.display_order, p.exam_date NULLS LAST, lower(sub.name)`,
      [instituteId, examId],
    );
  }

  findPaper(instituteId, examId, paperId) {
    return queryOne(`${PAPER_SELECT} WHERE p.institute_id = $1 AND p.exam_id = $2 AND p.id = $3`, [
      instituteId,
      examId,
      paperId,
    ]);
  }

  subjectParents(instituteId, subjectId) {
    return queryOne(
      `SELECT standard_id AS "standardId", course_id AS "courseId" FROM edu.subjects
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [instituteId, subjectId],
    );
  }

  insertPaper(instituteId, examId, v) {
    return queryOne(
      `INSERT INTO edu.exam_papers
         (institute_id, exam_id, subject_id, exam_date, start_time, max_marks, pass_marks, display_order, mode,
          duration_minutes, opens_at, closes_at, shuffle_questions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [
        instituteId,
        examId,
        v.subjectId,
        v.examDate ?? null,
        v.startTime ?? null,
        v.maxMarks,
        v.passMarks,
        v.displayOrder ?? 0,
        v.mode ?? 'OFFLINE',
        v.durationMinutes ?? null,
        v.opensAt ?? null,
        v.closesAt ?? null,
        v.shuffleQuestions ?? true,
      ],
    );
  }

  updatePaper(instituteId, examId, paperId, version, changes) {
    const columns = {
      examDate: 'exam_date',
      startTime: 'start_time',
      maxMarks: 'max_marks',
      passMarks: 'pass_marks',
      displayOrder: 'display_order',
      durationMinutes: 'duration_minutes',
      opensAt: 'opens_at',
      closesAt: 'closes_at',
      shuffleQuestions: 'shuffle_questions',
    };
    const sets = [];
    const params = [instituteId, examId, paperId, version];
    for (const [key, column] of Object.entries(columns)) {
      if (!Object.hasOwn(changes, key)) continue;
      params.push(changes[key] === '' ? null : changes[key]);
      sets.push(`${column} = $${params.length}`);
    }
    return queryOne(
      `UPDATE edu.exam_papers SET ${[...sets, 'version = version + 1'].join(', ')}
        WHERE institute_id = $1 AND exam_id = $2 AND id = $3 AND version = $4 RETURNING id`,
      params,
    );
  }

  deletePaper(instituteId, examId, paperId, version) {
    return queryOne(
      `DELETE FROM edu.exam_papers WHERE institute_id = $1 AND exam_id = $2 AND id = $3 AND version = $4
         AND NOT EXISTS (SELECT 1 FROM edu.exam_marks m WHERE m.institute_id = $1 AND m.paper_id = $3)
       RETURNING id`,
      [instituteId, examId, paperId, version],
    );
  }

  // Marks sheets --------------------------------------------------------------------------------

  /**
   * Every (paper, section or batch) sheet of the exam with progress. `memberId` (teachers without exam
   * management) keeps the sheets they teach: an allocation for the subject in that group, or class teacher.
   */
  listSheets(instituteId, examId, memberId) {
    return queryRows(
      `WITH e AS (SELECT * FROM edu.exams WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL),
       groups AS (
         SELECT sec.id AS section_id, NULL::uuid AS batch_id, st.name || ' – ' || sec.name AS label
           FROM e JOIN edu.sections sec ON sec.institute_id = e.institute_id AND sec.standard_id = e.standard_id
           JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
          WHERE sec.deleted_at IS NULL
         UNION ALL
         SELECT NULL::uuid, b.id, co.name || ' – ' || b.name
           FROM e JOIN edu.batches b ON b.id = ANY (${EXAM_BATCHES('e')})
           JOIN edu.courses co ON co.institute_id = b.institute_id AND co.id = b.course_id)
       SELECT p.id AS "paperId", p.subject_id AS "subjectId", sub.name AS "subjectName",
              p.max_marks::float8 AS "maxMarks", g.section_id AS "sectionId", g.batch_id AS "batchId",
              g.label AS "groupName",
              (SELECT count(*)::int FROM edu.students s
                WHERE ${IN_EXAM('s', 'e')} AND ${IN_GROUP('s', 'g.section_id', 'g.batch_id')}) AS "studentCount",
              (SELECT count(*)::int FROM edu.exam_marks m JOIN edu.students s
                    ON s.institute_id = m.institute_id AND s.id = m.student_id
                WHERE m.institute_id = $1 AND m.paper_id = p.id AND ${IN_EXAM('s', 'e')}
                  AND ${IN_GROUP('s', 'g.section_id', 'g.batch_id')}) AS "enteredCount"
         FROM e
         JOIN edu.exam_papers p ON p.institute_id = e.institute_id AND p.exam_id = e.id
         JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
         CROSS JOIN groups g
        WHERE $3::uuid IS NULL
           OR EXISTS (SELECT 1 FROM edu.faculty_allocations fa
                        JOIN edu.teachers t ON t.institute_id = fa.institute_id AND t.id = fa.teacher_id
                       WHERE fa.institute_id = $1 AND t.member_id = $3 AND fa.subject_id = p.subject_id
                         AND fa.section_id IS NOT DISTINCT FROM g.section_id
                         AND fa.batch_id IS NOT DISTINCT FROM g.batch_id
                         AND t.deleted_at IS NULL AND t.status <> 'INACTIVE')
           OR EXISTS (SELECT 1 FROM edu.sections cs
                        JOIN edu.teachers t ON t.institute_id = cs.institute_id AND t.id = cs.class_teacher_id
                       WHERE cs.institute_id = $1 AND cs.id = g.section_id AND t.member_id = $3
                         AND t.deleted_at IS NULL AND t.status <> 'INACTIVE')
        ORDER BY p.display_order, lower(sub.name), g.label`,
      [instituteId, examId, memberId ?? null],
    );
  }

  /** Whether the section or batch is one of the exam's groups. */
  async isExamGroup(instituteId, examId, { sectionId = null, batchId = null }) {
    const row = await queryOne(
      `SELECT EXISTS (
         SELECT 1 FROM edu.exams e
          WHERE e.institute_id = $1 AND e.id = $2 AND e.deleted_at IS NULL
            AND (($3::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM edu.sections sec WHERE sec.institute_id = $1
                     AND sec.id = $3 AND sec.standard_id = e.standard_id AND sec.deleted_at IS NULL))
              OR ($4::uuid IS NOT NULL AND $4 = ANY (${EXAM_BATCHES('e')})))) AS ok`,
      [instituteId, examId, sectionId, batchId],
    );
    return row.ok;
  }

  /** Students of one sheet with their current marks for the paper. */
  marksSheet(instituteId, examId, paperId, { sectionId = null, batchId = null }) {
    return queryRows(
      `SELECT s.id AS "studentId", s.full_name AS "fullName", s.student_code AS "studentCode",
              s.roll_number AS "rollNumber", m.marks::float8 AS marks, COALESCE(m.is_absent, false) AS "isAbsent",
              m.remarks, m.version, m.updated_at AS "updatedAt"
         FROM edu.exams e
         JOIN edu.students s ON ${IN_EXAM('s', 'e')} AND ${IN_GROUP('s', '$4', '$5')}
         LEFT JOIN edu.exam_marks m ON m.institute_id = s.institute_id AND m.paper_id = $3 AND m.student_id = s.id
        WHERE e.institute_id = $1 AND e.id = $2
        ORDER BY s.roll_number IS NULL, length(s.roll_number), s.roll_number, lower(s.full_name)`,
      [instituteId, examId, paperId, sectionId, batchId],
    );
  }

  /** New rows (no version) insert; existing rows update only at the version the client saw. */
  async saveMarks(instituteId, examId, paperId, entries, enteredBy) {
    const fresh = entries.filter((x) => x.version == null);
    const known = entries.filter((x) => x.version != null);
    const json = (rows) =>
      JSON.stringify(
        rows.map((x) => ({
          student_id: x.studentId,
          marks: x.isAbsent ? null : x.marks,
          is_absent: Boolean(x.isAbsent),
          remarks: x.remarks || null,
          version: x.version ?? null,
        })),
      );
    const inserted = fresh.length
      ? await queryRows(
          `INSERT INTO edu.exam_marks (institute_id, exam_id, paper_id, student_id, marks, is_absent, remarks, entered_by)
           SELECT $1, $2, $3, x.student_id, x.marks, x.is_absent, x.remarks, $5
             FROM jsonb_to_recordset($4::jsonb) AS x(student_id UUID, marks NUMERIC, is_absent BOOLEAN, remarks TEXT)
           ON CONFLICT (institute_id, paper_id, student_id) DO NOTHING
           RETURNING student_id`,
          [instituteId, examId, paperId, json(fresh), enteredBy],
        )
      : [];
    const updated = known.length
      ? await queryRows(
          `UPDATE edu.exam_marks m
              SET marks = x.marks, is_absent = x.is_absent, remarks = x.remarks, entered_by = $4,
                  version = m.version + 1
             FROM jsonb_to_recordset($3::jsonb) AS x(student_id UUID, marks NUMERIC, is_absent BOOLEAN,
                                                      remarks TEXT, version INTEGER)
            WHERE m.institute_id = $1 AND m.paper_id = $2 AND m.student_id = x.student_id AND m.version = x.version
           RETURNING m.student_id`,
          [instituteId, paperId, json(known), enteredBy],
        )
      : [];
    return { inserted: inserted.length, updated: updated.length, expected: entries.length };
  }

  /** Per paper: students of the exam without a marks row (absent must be marked explicitly). */
  missingMarks(instituteId, examId) {
    return queryRows(
      `SELECT p.id AS "paperId", sub.name AS "subjectName", count(s.id)::int AS missing
         FROM edu.exams e
         JOIN edu.exam_papers p ON p.institute_id = e.institute_id AND p.exam_id = e.id
         JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
         JOIN edu.students s ON ${IN_EXAM('s', 'e')}
        WHERE e.institute_id = $1 AND e.id = $2
          AND NOT EXISTS (SELECT 1 FROM edu.exam_marks m
                           WHERE m.institute_id = e.institute_id AND m.paper_id = p.id AND m.student_id = s.id)
        GROUP BY p.id, sub.name
        ORDER BY sub.name`,
      [instituteId, examId],
    );
  }

  // Results -------------------------------------------------------------------------------------

  /**
   * Results computed from the marks: every student of the exam, plus anyone with marks who has since left.
   * A missing or absent paper counts as not passed; absent in every paper is ABSENT. Rank by total
   * (ties share a rank), absentees unranked. Grades come from the exam's scale.
   */
  computeResults(instituteId, examId) {
    return queryRows(
      `WITH e AS (SELECT * FROM edu.exams WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL),
       pop AS (
         SELECT s.id FROM e JOIN edu.students s ON ${IN_EXAM('s', 'e')}
         UNION
         SELECT m.student_id FROM e JOIN edu.exam_marks m ON m.institute_id = e.institute_id AND m.exam_id = e.id),
       cells AS (
         SELECT pop.id AS student_id, p.id AS paper_id, sub.name AS subject, sub.code, p.max_marks, p.pass_marks,
                p.display_order, m.marks, COALESCE(m.is_absent, false) AS absent, m.id IS NULL AS missing
           FROM pop CROSS JOIN e
           JOIN edu.exam_papers p ON p.institute_id = e.institute_id AND p.exam_id = e.id
           JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
           LEFT JOIN edu.exam_marks m ON m.institute_id = e.institute_id AND m.paper_id = p.id
                                     AND m.student_id = pop.id),
       totals AS (
         SELECT c.student_id,
                sum(COALESCE(c.marks, 0)) AS total, sum(c.max_marks) AS max_total,
                bool_and(c.absent) AS all_absent,
                bool_or(c.missing OR c.absent OR c.marks < c.pass_marks) AS failed,
                jsonb_agg(jsonb_build_object(
                  'paperId', c.paper_id, 'subject', c.subject, 'code', c.code,
                  'maxMarks', c.max_marks::float8, 'passMarks', c.pass_marks::float8,
                  'marks', c.marks::float8, 'absent', c.absent, 'missing', c.missing,
                  'passed', NOT (c.missing OR c.absent OR c.marks < c.pass_marks),
                  'grade', CASE WHEN c.marks IS NULL THEN NULL
                                ELSE ${GRADE_FOR('round(c.marks * 100 / c.max_marks, 2)')} END)
                  ORDER BY c.display_order, c.subject) AS subjects
           FROM cells c CROSS JOIN e GROUP BY c.student_id),
       scored AS (
         SELECT t.*, round(t.total * 100 / t.max_total, 2) AS percentage,
                CASE WHEN t.all_absent THEN 'ABSENT' WHEN t.failed THEN 'FAIL' ELSE 'PASS' END AS outcome
           FROM totals t)
       SELECT s.id AS "studentId", s.full_name AS "studentName", s.student_code AS "studentCode",
              s.roll_number AS "rollNumber",
              COALESCE(CASE WHEN e.standard_id IS NOT NULL THEN st.name || ' – ' || sec.name END,
                       co.name || COALESCE(' – ' || COALESCE(eb.name, ba.name), ''), '—') AS "classLabel",
              x.total::float8 AS "totalMarks", x.max_total::float8 AS "maxTotal", x.percentage::float8 AS percentage,
              CASE WHEN x.outcome = 'ABSENT' THEN NULL ELSE ${GRADE_FOR('x.percentage')} END AS grade,
              x.outcome,
              CASE WHEN x.outcome = 'ABSENT' THEN NULL
                   ELSE rank() OVER (PARTITION BY x.outcome = 'ABSENT' ORDER BY x.total DESC)::int END AS rank,
              x.subjects
         FROM scored x CROSS JOIN e
         JOIN edu.students s ON s.institute_id = e.institute_id AND s.id = x.student_id
         LEFT JOIN edu.sections sec ON sec.institute_id = s.institute_id AND sec.id = s.section_id
         LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
         LEFT JOIN edu.batches eb ON eb.institute_id = e.institute_id AND eb.id = e.batch_id
         LEFT JOIN edu.batches ba ON ba.institute_id = s.institute_id AND ba.id = s.batch_id AND ba.course_id = e.course_id
         LEFT JOIN edu.courses co ON co.institute_id = e.institute_id AND co.id = e.course_id
        ORDER BY x.outcome = 'ABSENT', x.total DESC, lower(s.full_name)`,
      [instituteId, examId],
    );
  }

  insertResults(instituteId, examId, round, rows, publishedBy) {
    return queryRows(
      `INSERT INTO edu.exam_results
         (institute_id, exam_id, student_id, round, student_name, student_code, roll_number, class_label,
          total_marks, max_total, percentage, grade, outcome, rank, subjects, verification_code,
          published_at, published_by)
       SELECT $1, $2, x."studentId", $3, x."studentName", x."studentCode", x."rollNumber", x."classLabel",
              x."totalMarks", x."maxTotal", x.percentage, x.grade, x.outcome, x.rank, x.subjects,
              x."verificationCode", now(), $5
         FROM jsonb_to_recordset($4::jsonb) AS x("studentId" UUID, "studentName" TEXT, "studentCode" TEXT,
              "rollNumber" TEXT, "classLabel" TEXT, "totalMarks" NUMERIC, "maxTotal" NUMERIC, percentage NUMERIC,
              grade TEXT, outcome TEXT, rank INTEGER, subjects JSONB, "verificationCode" TEXT)
       RETURNING id`,
      [instituteId, examId, round, JSON.stringify(rows), publishedBy],
    );
  }

  supersedeResults(instituteId, examId) {
    return queryRows(
      `UPDATE edu.exam_results SET superseded_at = now()
        WHERE institute_id = $1 AND exam_id = $2 AND superseded_at IS NULL RETURNING id`,
      [instituteId, examId],
    );
  }

  publishedResults(instituteId, examId) {
    return queryRows(
      `${RESULT_SELECT} WHERE r.institute_id = $1 AND r.exam_id = $2 AND r.superseded_at IS NULL
        ORDER BY r.rank NULLS LAST, r.total_marks DESC, lower(r.student_name)`,
      [instituteId, examId],
    );
  }

  publishedResult(instituteId, examId, studentId) {
    return queryOne(
      `${RESULT_SELECT} WHERE r.institute_id = $1 AND r.exam_id = $2 AND r.student_id = $3 AND r.superseded_at IS NULL`,
      [instituteId, examId, studentId],
    );
  }

  /** Per paper: entered, absent, average, highest, lowest and passed (over entered marks). */
  paperStatistics(instituteId, examId) {
    return queryRows(
      `SELECT p.id AS "paperId", sub.name AS "subjectName", p.max_marks::float8 AS "maxMarks",
              count(m.id)::int AS entered, count(m.id) FILTER (WHERE m.is_absent)::int AS absent,
              round(avg(m.marks), 2)::float8 AS average, max(m.marks)::float8 AS highest,
              min(m.marks)::float8 AS lowest, count(m.id) FILTER (WHERE m.marks >= p.pass_marks)::int AS passed
         FROM edu.exam_papers p
         JOIN edu.subjects sub ON sub.institute_id = p.institute_id AND sub.id = p.subject_id
         LEFT JOIN edu.exam_marks m ON m.institute_id = p.institute_id AND m.paper_id = p.id
        WHERE p.institute_id = $1 AND p.exam_id = $2
        GROUP BY p.id, sub.name, p.display_order
        ORDER BY p.display_order, sub.name`,
      [instituteId, examId],
    );
  }

  // Public lookups (no signed-in user; the caller's transaction is bound to one institute) ---------

  studentByCodeAndBirth(instituteId, studentCode, dateOfBirth) {
    return queryOne(
      `SELECT id FROM edu.students
        WHERE institute_id = $1 AND upper(student_code) = upper($2) AND date_of_birth = $3 AND deleted_at IS NULL`,
      [instituteId, studentCode, dateOfBirth],
    );
  }

  publishedResultsForStudent(instituteId, studentId) {
    return queryRows(
      `${RESULT_SELECT.replace(
        'FROM edu.exam_results r',
        `, e.name AS "examName", e.exam_type AS "examType",
               to_char(e.starts_on, 'YYYY-MM-DD') AS "startsOn", e.result_note AS "resultNote"
          FROM edu.exam_results r
          JOIN edu.exams e ON e.institute_id = r.institute_id AND e.id = r.exam_id`,
      )}
        WHERE r.institute_id = $1 AND r.student_id = $2 AND r.superseded_at IS NULL
          AND e.status = 'PUBLISHED' AND e.deleted_at IS NULL
        ORDER BY e.starts_on DESC`,
      [instituteId, studentId],
    );
  }

  resultByVerificationCode(instituteId, code) {
    return queryOne(
      `SELECT r.student_name AS "studentName", r.student_code AS "studentCode", r.class_label AS "classLabel",
              r.total_marks::float8 AS "totalMarks", r.max_total::float8 AS "maxTotal",
              r.percentage::float8 AS percentage, r.grade, r.outcome, r.rank, r.published_at AS "publishedAt",
              r.superseded_at AS "supersededAt", e.name AS "examName"
         FROM edu.exam_results r
         JOIN edu.exams e ON e.institute_id = r.institute_id AND e.id = r.exam_id
        WHERE r.institute_id = $1 AND r.verification_code = $2`,
      [instituteId, code],
    );
  }
}

export const examinationRepository = new ExaminationRepository();
