import { queryOne } from '../../database/query.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';

/**
 * The student record linked to the signed-in account (students.user_id), with what the portal needs to
 * scope everything else: class or course, section or batch, extra batches and branch. Never an id sent by
 * the client. Runs inside the caller's tenant transaction.
 */
export const findOwnStudent = (instituteId, userId) =>
  queryOne(
    `SELECT s.id, s.full_name AS "fullName", s.student_code AS "studentCode", s.status, s.gender,
            to_char(s.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth",
            to_char(s.admission_date, 'YYYY-MM-DD') AS "admissionDate", s.roll_number AS "rollNumber",
            s.email, s.phone, s.branch_id AS "branchId", br.name AS "branchName",
            s.standard_id AS "standardId", st.name AS "standardName", s.section_id AS "sectionId",
            sec.name AS "sectionName", s.course_id AS "courseId", c.name AS "courseName",
            s.batch_id AS "batchId", b.name AS "batchName", ses.name AS "sessionName",
            COALESCE((SELECT array_agg(be.batch_id ORDER BY be.batch_id) FROM edu.batch_enrollments be
                       WHERE be.institute_id = s.institute_id AND be.student_id = s.id AND be.ended_on IS NULL),
                     '{}'::uuid[]) AS "extraBatchIds"
       FROM edu.students s
       LEFT JOIN edu.branches br ON br.institute_id = s.institute_id AND br.id = s.branch_id
       LEFT JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
       LEFT JOIN edu.sections sec ON sec.institute_id = s.institute_id AND sec.id = s.section_id
       LEFT JOIN edu.courses c ON c.institute_id = s.institute_id AND c.id = s.course_id
       LEFT JOIN edu.batches b ON b.institute_id = s.institute_id AND b.id = s.batch_id
       LEFT JOIN edu.academic_sessions ses ON ses.institute_id = s.institute_id AND ses.id = s.academic_session_id
      WHERE s.institute_id = $1 AND s.user_id = $2 AND s.deleted_at IS NULL`,
    [instituteId, userId],
  );

/** Every batch the student attends: the main batch plus active extra enrollments. */
export const batchIdsOf = (student) => [
  ...new Set([student.batchId, ...(student.extraBatchIds ?? [])].filter(Boolean)),
];

/** Class label for the portal: "Class 6 – A" or "JEE 2027 – Morning". */
export const classLabelOf = (s) =>
  s.standardName
    ? [s.standardName, s.sectionName].filter(Boolean).join(' – ')
    : [s.courseName, s.batchName].filter(Boolean).join(' – ') || null;

/**
 * The signed-in student, or 403. `allowInactive` lets a transferred or passed-out student still read their
 * own documents, results and fee statement; everything else needs an ACTIVE record.
 */
export const requireOwnStudent = async (ctx, { allowInactive = false } = {}) => {
  const student = await findOwnStudent(ctx.instituteId, ctx.userId);
  if (!student) {
    throw new AppError('Your account is not linked to a student record.', {
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  }
  if (!allowInactive && student.status !== 'ACTIVE') {
    throw new AppError('Your student record is not active.', { statusCode: 403, code: ERROR_CODES.FORBIDDEN });
  }
  return student;
};
