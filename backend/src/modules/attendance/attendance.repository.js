import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { inBatchSql } from '../student/batch-enrollment.repository.js';

// Students of the section ($first) or batch ($first + 1); a batch includes students enrolled in it as an
// extra batch.
const groupFilter = (alias, first) =>
  `(($${first}::uuid IS NOT NULL AND ${alias}.section_id = $${first})
    OR ($${first + 1}::uuid IS NOT NULL AND ${inBatchSql(alias, `$${first + 1}::uuid`)}))`;

// A mark belongs to one slot: day, class (section or batch) and subject (none in daily mode).
const slotJoin = (dateSql, first) =>
  `a.institute_id = s.institute_id AND a.student_id = s.id AND ${dateSql}
   AND a.section_id IS NOT DISTINCT FROM $${first}::uuid AND a.batch_id IS NOT DISTINCT FROM $${first + 1}::uuid
   AND a.subject_id IS NOT DISTINCT FROM $${first + 2}::uuid`;

class AttendanceRepository {
  /** Upserts one slot's marks; `inserted` tells new rows from re-marks. Who may re-mark is decided by the service. */
  async upsertMarks({ instituteId, date, sectionId, batchId, subjectId, markedBy, entries }) {
    return queryRows(
      `INSERT INTO edu.student_attendance
         (institute_id, student_id, attendance_date, section_id, batch_id, subject_id, status, remarks, marked_by)
       SELECT $1, e.student_id, $2::date, $3, $4, $5, e.status, e.remarks, $6
       FROM jsonb_to_recordset($7::jsonb) AS e(student_id uuid, status edu.student_attendance_status, remarks text)
       ON CONFLICT ON CONSTRAINT student_attendance_slot_key DO UPDATE
         SET status = EXCLUDED.status, remarks = EXCLUDED.remarks, marked_by = EXCLUDED.marked_by,
             version = edu.student_attendance.version + 1, updated_at = now()
       RETURNING id, student_id AS "studentId", status, (xmax = 0) AS inserted`,
      [instituteId, date, sectionId ?? null, batchId ?? null, subjectId ?? null, markedBy, JSON.stringify(entries)],
    );
  }

  async roster({ instituteId, date, sectionId, batchId, subjectId }) {
    return queryRows(
      `SELECT s.id AS "studentId", s.student_code AS "studentCode", s.full_name AS "fullName",
              s.roll_number AS "rollNumber", a.id AS "attendanceId", a.status, a.remarks, a.version
       FROM edu.students s
       LEFT JOIN edu.student_attendance a ON ${slotJoin('a.attendance_date = $2', 3)}
       WHERE s.institute_id = $1 AND s.deleted_at IS NULL AND s.status = 'ACTIVE' AND ${groupFilter('s', 3)}
       ORDER BY s.roll_number NULLS LAST, s.full_name`,
      [instituteId, date, sectionId ?? null, batchId ?? null, subjectId ?? null],
    );
  }

  async studentHistory({ instituteId, studentId, from, to }) {
    return queryRows(
      `SELECT a.id, a.attendance_date AS "date", a.status, a.remarks, a.subject_id AS "subjectId",
              sub.name AS "subjectName", COALESCE(st.name || ' – ' || sec.name, co.name || ' – ' || b.name) AS "groupName"
       FROM edu.student_attendance a
       LEFT JOIN edu.subjects sub ON sub.institute_id = a.institute_id AND sub.id = a.subject_id
       LEFT JOIN edu.sections sec ON sec.institute_id = a.institute_id AND sec.id = a.section_id
       LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
       LEFT JOIN edu.batches b ON b.institute_id = a.institute_id AND b.id = a.batch_id
       LEFT JOIN edu.courses co ON co.institute_id = b.institute_id AND co.id = b.course_id
       WHERE a.institute_id = $1 AND a.student_id = $2 AND a.attendance_date BETWEEN $3 AND $4
       ORDER BY a.attendance_date DESC, sub.name NULLS FIRST`,
      [instituteId, studentId, from, to],
    );
  }

  // Aggregated in PostgreSQL, never over pages in JS.
  async monthlyReport({ instituteId, monthStart, sectionId, batchId, subjectId }) {
    return queryRows(
      `SELECT s.id AS "studentId", s.student_code AS "studentCode", s.full_name AS "fullName",
              COUNT(a.id) FILTER (WHERE a.status = 'PRESENT')::int AS present,
              COUNT(a.id) FILTER (WHERE a.status = 'LATE')::int AS late,
              COUNT(a.id) FILTER (WHERE a.status = 'ABSENT')::int AS absent,
              COUNT(a.id)::int AS "markedDays",
              CASE WHEN COUNT(a.id) = 0 THEN NULL
                   ELSE round(100.0 * COUNT(a.id) FILTER (WHERE a.status IN ('PRESENT', 'LATE')) / COUNT(a.id), 1)::text
              END AS "attendancePercent"
       FROM edu.students s
       LEFT JOIN edu.student_attendance a
         ON ${slotJoin("a.attendance_date >= $2::date AND a.attendance_date < ($2::date + interval '1 month')", 3)}
       WHERE s.institute_id = $1 AND s.deleted_at IS NULL AND s.status = 'ACTIVE' AND ${groupFilter('s', 3)}
       GROUP BY s.id
       ORDER BY s.roll_number NULLS LAST, s.full_name`,
      [instituteId, monthStart, sectionId ?? null, batchId ?? null, subjectId ?? null],
    );
  }

  /** The class of a mark is the one it was taken in (not the student's current placement). */
  async findById(instituteId, attendanceId) {
    return queryOne(
      `SELECT a.id, a.student_id AS "studentId", a.attendance_date AS "date", a.status,
              a.section_id AS "sectionId", a.batch_id AS "batchId", a.subject_id AS "subjectId"
       FROM edu.student_attendance a
       WHERE a.institute_id = $1 AND a.id = $2`,
      [instituteId, attendanceId],
    );
  }

  /**
   * Subjects of a section's class or a batch's course (plus institute-wide subjects). With `memberId`, only
   * those the member teaches there, or all of them when the member is the section's class teacher.
   */
  async subjectsForGroup({ instituteId, sectionId, batchId, memberId = null }) {
    return queryRows(
      `SELECT sub.id, sub.name, sub.code
         FROM edu.subjects sub
        WHERE sub.institute_id = $1 AND sub.deleted_at IS NULL
          AND (($2::uuid IS NOT NULL AND sub.course_id IS NULL AND (sub.standard_id IS NULL OR sub.standard_id =
                 (SELECT standard_id FROM edu.sections WHERE institute_id = $1 AND id = $2)))
            OR ($3::uuid IS NOT NULL AND sub.standard_id IS NULL AND (sub.course_id IS NULL OR sub.course_id =
                 (SELECT course_id FROM edu.batches WHERE institute_id = $1 AND id = $3))))
          AND ($4::uuid IS NULL
            OR EXISTS (SELECT 1 FROM edu.faculty_allocations fa
                         JOIN edu.teachers t ON t.institute_id = fa.institute_id AND t.id = fa.teacher_id
                        WHERE fa.institute_id = $1 AND fa.subject_id = sub.id AND t.member_id = $4
                          AND fa.section_id IS NOT DISTINCT FROM $2 AND fa.batch_id IS NOT DISTINCT FROM $3
                          AND t.deleted_at IS NULL AND t.status <> 'INACTIVE')
            OR EXISTS (SELECT 1 FROM edu.sections s
                         JOIN edu.teachers t ON t.institute_id = s.institute_id AND t.id = s.class_teacher_id
                        WHERE s.institute_id = $1 AND s.id = $2 AND t.member_id = $4 AND s.deleted_at IS NULL
                          AND t.deleted_at IS NULL AND t.status <> 'INACTIVE'))
        ORDER BY sub.name`,
      [instituteId, sectionId ?? null, batchId ?? null, memberId],
    );
  }

  // Settings -----------------------------------------------------------------

  async getSettings(instituteId) {
    return queryOne(
      `SELECT mode, version, updated_at AS "updatedAt" FROM edu.student_attendance_settings WHERE institute_id = $1`,
      [instituteId],
    );
  }

  /** First save (the unsaved default reads as version 1): null when another request created the row first. */
  async insertSettings(instituteId, { mode, updatedBy }) {
    return queryOne(
      `INSERT INTO edu.student_attendance_settings (institute_id, mode, updated_by, version) VALUES ($1, $2, $3, 2)
       ON CONFLICT (institute_id) DO NOTHING
       RETURNING mode, version, updated_at AS "updatedAt"`,
      [instituteId, mode, updatedBy],
    );
  }

  async updateSettings(instituteId, { mode, version, updatedBy }) {
    return queryOne(
      `UPDATE edu.student_attendance_settings SET mode = $2, updated_by = $4, version = version + 1
        WHERE institute_id = $1 AND version = $3
       RETURNING mode, version, updated_at AS "updatedAt"`,
      [instituteId, mode, version, updatedBy],
    );
  }

  async setStatus(instituteId, attendanceId, status, markedBy) {
    return queryOne(
      `UPDATE edu.student_attendance
       SET status = $3, marked_by = $4, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 RETURNING id, status`,
      [instituteId, attendanceId, status, markedBy],
    );
  }

  // Corrections --------------------------------------------------------------

  async createCorrection({ instituteId, attendanceId, requestedStatus, reason, requestedBy }) {
    return queryOne(
      `INSERT INTO edu.student_attendance_corrections (institute_id, attendance_id, requested_status, reason, requested_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, attendance_id AS "attendanceId", requested_status AS "requestedStatus", reason, status, version,
                 created_at AS "createdAt"`,
      [instituteId, attendanceId, requestedStatus, reason, requestedBy],
    );
  }

  async lockCorrection(instituteId, correctionId) {
    return queryOne(
      `SELECT id, attendance_id AS "attendanceId", requested_status AS "requestedStatus", status, version
       FROM edu.student_attendance_corrections WHERE institute_id = $1 AND id = $2 FOR UPDATE`,
      [instituteId, correctionId],
    );
  }

  async decideCorrection({ instituteId, correctionId, status, note, decidedBy, version }) {
    return queryOne(
      `UPDATE edu.student_attendance_corrections
       SET status = $3, decision_note = $4, decided_by = $5, decided_at = now(), version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND status = 'PENDING' AND version = $6
       RETURNING id, attendance_id AS "attendanceId", requested_status AS "requestedStatus", status,
                 decision_note AS "decisionNote", decided_at AS "decidedAt", version`,
      [instituteId, correctionId, status, note ?? null, decidedBy, version],
    );
  }

  async paginateCorrections(instituteId, { page, limit, status, requestedBy }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT c.id, c.attendance_id AS "attendanceId", c.requested_status AS "requestedStatus", c.reason, c.status,
              c.decision_note AS "decisionNote", c.version, c.created_at AS "createdAt",
              a.attendance_date AS "date", a.status AS "currentStatus", s.full_name AS "studentName",
              s.student_code AS "studentCode", COUNT(*) OVER() AS _total_count
       FROM edu.student_attendance_corrections c
       JOIN edu.student_attendance a ON a.institute_id = c.institute_id AND a.id = c.attendance_id
       JOIN edu.students s ON s.institute_id = a.institute_id AND s.id = a.student_id
       WHERE c.institute_id = $1
         AND ($2::edu.request_status IS NULL OR c.status = $2)
         AND ($3::uuid IS NULL OR c.requested_by = $3)
       ORDER BY c.created_at DESC
       LIMIT $4 OFFSET $5`,
      [instituteId, status ?? null, requestedBy ?? null, pg.limit, pg.offset],
    );
    return {
      items: rows.map(({ _total_count, ...r }) => r),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  /** One day's marks across the caller's scope, counted in SQL. */
  async daySummary({ instituteId, date, scope }) {
    return queryOne(
      `SELECT COUNT(*) FILTER (WHERE a.status = 'PRESENT')::int AS present,
              COUNT(*) FILTER (WHERE a.status = 'LATE')::int AS late,
              COUNT(*) FILTER (WHERE a.status = 'ABSENT')::int AS absent,
              COUNT(*)::int AS marked
       FROM edu.student_attendance a
       WHERE a.institute_id = $1 AND a.attendance_date = $2
         AND ($3::boolean OR a.section_id = ANY($4::uuid[]) OR a.batch_id = ANY($5::uuid[]))`,
      [instituteId, date, scope.full, scope.sectionIds, scope.batchIds],
    );
  }

  /** Sections and batches the caller may take attendance for, with display names. */
  async listMarkableGroups({ instituteId, scope }) {
    return queryRows(
      `SELECT 'SECTION' AS kind, s.id, st.name || ' – ' || s.name AS name, st.display_order AS sort_key
       FROM edu.sections s JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
       WHERE s.institute_id = $1 AND s.deleted_at IS NULL AND st.deleted_at IS NULL
         AND ($2::boolean OR s.id = ANY($3::uuid[]))
       UNION ALL
       SELECT 'BATCH', b.id, c.name || ' – ' || b.name, 10000
       FROM edu.batches b JOIN edu.courses c ON c.institute_id = b.institute_id AND c.id = b.course_id
       WHERE b.institute_id = $1 AND b.deleted_at IS NULL AND c.deleted_at IS NULL
         AND ($2::boolean OR b.id = ANY($4::uuid[]))
       ORDER BY 4, 3`,
      [instituteId, scope.full, scope.sectionIds, scope.batchIds],
    );
  }
}

export const attendanceRepository = new AttendanceRepository();
