import { queryOne, queryRows } from '../../database/query.js';

// Promotion history (append-only) and the placement changes it makes. Tenant store, RLS-bound.

class StudentPromotionRepository {
  insert(instituteId, row) {
    return queryOne(
      `INSERT INTO edu.student_promotions
         (institute_id, student_id, action, from_session_id, from_standard_id, from_section_id,
          to_session_id, to_standard_id, to_section_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        instituteId,
        row.studentId,
        row.action,
        row.fromSessionId,
        row.fromStandardId,
        row.fromSectionId,
        row.toSessionId,
        row.toStandardId,
        row.toSectionId,
        row.createdBy,
      ],
    );
  }

  /** Moves a student to a new session and class; roll numbers are given again in the new class. */
  movePlacement(instituteId, studentId, { sessionId, standardId, sectionId }) {
    return queryOne(
      `UPDATE edu.students
          SET academic_session_id = $3, standard_id = $4, section_id = $5, roll_number = NULL,
              version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND status = 'ACTIVE' AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, studentId, sessionId, standardId, sectionId],
    );
  }

  graduate(instituteId, studentId) {
    return queryOne(
      `UPDATE edu.students
          SET status = 'ALUMNI', status_reason = 'Graduated', version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND status = 'ACTIVE' AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, studentId],
    );
  }

  /** Current placement of the given students (for the history rows). */
  placements(instituteId, studentIds) {
    return queryRows(
      `SELECT id, academic_session_id AS "sessionId", standard_id AS "standardId", section_id AS "sectionId"
         FROM edu.students WHERE institute_id = $1 AND id = ANY ($2::uuid[]) AND deleted_at IS NULL`,
      [instituteId, studentIds],
    );
  }

  history(instituteId, { studentId = null, sessionId = null }) {
    return queryRows(
      `SELECT p.id, p.student_id AS "studentId", s.full_name AS "studentName", s.student_code AS "studentCode",
              p.action, fs.name AS "fromSession", fst.name || ' – ' || fsec.name AS "fromClass",
              ts.name AS "toSession", tst.name || ' – ' || tsec.name AS "toClass",
              p.created_by AS "createdBy", p.created_at AS "createdAt"
         FROM edu.student_promotions p
         JOIN edu.students s ON s.institute_id = p.institute_id AND s.id = p.student_id
         LEFT JOIN edu.academic_sessions fs ON fs.institute_id = p.institute_id AND fs.id = p.from_session_id
         LEFT JOIN edu.standards fst ON fst.institute_id = p.institute_id AND fst.id = p.from_standard_id
         LEFT JOIN edu.sections fsec ON fsec.institute_id = p.institute_id AND fsec.id = p.from_section_id
         LEFT JOIN edu.academic_sessions ts ON ts.institute_id = p.institute_id AND ts.id = p.to_session_id
         LEFT JOIN edu.standards tst ON tst.institute_id = p.institute_id AND tst.id = p.to_standard_id
         LEFT JOIN edu.sections tsec ON tsec.institute_id = p.institute_id AND tsec.id = p.to_section_id
        WHERE p.institute_id = $1
          AND ($2::uuid IS NULL OR p.student_id = $2)
          AND ($3::uuid IS NULL OR p.from_session_id = $3)
        ORDER BY p.created_at DESC, s.full_name
        LIMIT 500`,
      [instituteId, studentId, sessionId],
    );
  }

  /** Numbers the active students of a section or batch 1..n, by name or by admission order. */
  assignRollNumbers(instituteId, { sectionId = null, batchId = null }, order) {
    const orderBy = order === 'ADMISSION' ? 'admission_date, student_code' : 'lower(full_name), student_code';
    return queryRows(
      `WITH ranked AS (
         SELECT id, row_number() OVER (ORDER BY ${orderBy}) AS n
           FROM edu.students
          WHERE institute_id = $1 AND status = 'ACTIVE' AND deleted_at IS NULL
            AND section_id IS NOT DISTINCT FROM $2 AND batch_id IS NOT DISTINCT FROM $3
            AND ($2::uuid IS NOT NULL OR $3::uuid IS NOT NULL)
       )
       UPDATE edu.students s SET roll_number = ranked.n::text, version = s.version + 1, updated_at = now()
         FROM ranked
        WHERE s.institute_id = $1 AND s.id = ranked.id
       RETURNING s.id`,
      [instituteId, sectionId, batchId],
    );
  }
}

export const studentPromotionRepository = new StudentPromotionRepository();
