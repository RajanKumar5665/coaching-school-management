import { queryOne, queryRows } from '../../database/query.js';

// A coaching student's main batch is students.batch_id; extra batches are open rows here. "Student X is in
// batch B" therefore means: main batch B, or an open enrollment in B. These fragments are the one place
// that rule is written; every roster, scope and count uses them.

/** SQL: the student `alias` is in the batch given by the SQL expression `batchExpr`. */
export const inBatchSql = (alias, batchExpr) =>
  `(${alias}.batch_id = ${batchExpr} OR EXISTS (
     SELECT 1 FROM edu.batch_enrollments be
      WHERE be.institute_id = ${alias}.institute_id AND be.student_id = ${alias}.id
        AND be.batch_id = ${batchExpr} AND be.ended_on IS NULL))`;

/** SQL: the student `alias` is in any batch of the uuid[] expression `arrayExpr`. */
export const inAnyBatchSql = (alias, arrayExpr) =>
  `(${alias}.batch_id = ANY(${arrayExpr}) OR EXISTS (
     SELECT 1 FROM edu.batch_enrollments be
      WHERE be.institute_id = ${alias}.institute_id AND be.student_id = ${alias}.id
        AND be.batch_id = ANY(${arrayExpr}) AND be.ended_on IS NULL))`;

const ENROLLMENT_SELECT = `
  SELECT e.id, e.student_id AS "studentId", e.batch_id AS "batchId", b.name AS "batchName",
         c.id AS "courseId", c.name AS "courseName",
         to_char(e.enrolled_on, 'YYYY-MM-DD') AS "enrolledOn", to_char(e.ended_on, 'YYYY-MM-DD') AS "endedOn",
         e.version, e.created_at AS "createdAt"
    FROM edu.batch_enrollments e
    JOIN edu.batches b ON b.institute_id = e.institute_id AND b.id = e.batch_id
    JOIN edu.courses c ON c.institute_id = b.institute_id AND c.id = b.course_id`;

class BatchEnrollmentRepository {
  listForStudent(instituteId, studentId) {
    return queryRows(
      `${ENROLLMENT_SELECT} WHERE e.institute_id = $1 AND e.student_id = $2
        ORDER BY e.ended_on IS NULL DESC, e.enrolled_on DESC, b.name`,
      [instituteId, studentId],
    );
  }

  findById(instituteId, studentId, enrollmentId) {
    return queryOne(`${ENROLLMENT_SELECT} WHERE e.institute_id = $1 AND e.student_id = $2 AND e.id = $3`, [
      instituteId,
      studentId,
      enrollmentId,
    ]);
  }

  insert(instituteId, { studentId, batchId, enrolledOn, createdBy }) {
    return queryOne(
      `INSERT INTO edu.batch_enrollments (institute_id, student_id, batch_id, enrolled_on, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [instituteId, studentId, batchId, enrolledOn, createdBy],
    );
  }

  end(instituteId, enrollmentId, version, endedOn) {
    return queryOne(
      `UPDATE edu.batch_enrollments SET ended_on = $4, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND ended_on IS NULL RETURNING id`,
      [instituteId, enrollmentId, version, endedOn],
    );
  }

  /** Open extra-batch ids of one student (for scope checks). */
  async openBatchIds(instituteId, studentId) {
    const rows = await queryRows(
      `SELECT batch_id FROM edu.batch_enrollments WHERE institute_id = $1 AND student_id = $2 AND ended_on IS NULL`,
      [instituteId, studentId],
    );
    return rows.map((r) => r.batch_id);
  }
}

export const batchEnrollmentRepository = new BatchEnrollmentRepository();
