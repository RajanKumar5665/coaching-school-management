import { queryRows } from '../../database/query.js';

/**
 * Card data for live students: placement names, session, primary contact and the live photo's key.
 * filter: { studentId } | { sectionId } | { batchId } (groups: ACTIVE students only, by roll number).
 */
export const listIdCardRows = async (instituteId, filter) => {
  const params = [instituteId];
  let where = 's.institute_id = $1 AND s.deleted_at IS NULL';
  if (filter.studentId) {
    params.push(filter.studentId);
    where += ` AND s.id = $${params.length}`;
  } else {
    params.push(filter.sectionId ?? filter.batchId);
    where += ` AND s.status = 'ACTIVE' AND s.${filter.sectionId ? 'section_id' : 'batch_id'} = $${params.length}`;
  }
  return queryRows(
    `SELECT s.id, s.student_code, s.full_name, s.date_of_birth, s.phone, s.roll_number,
            st.name AS standard_name, sec.name AS section_name, c.name AS course_name, b.name AS batch_name,
            ses.name AS session_name,
            (SELECT p.phone FROM edu.student_parents sp
               JOIN edu.parents p ON p.institute_id = sp.institute_id AND p.id = sp.parent_id
              WHERE sp.institute_id = s.institute_id AND sp.student_id = s.id AND p.phone IS NOT NULL
              ORDER BY sp.is_primary DESC, sp.created_at LIMIT 1) AS parent_phone,
            (SELECT d.storage_key FROM edu.student_documents d
              WHERE d.institute_id = s.institute_id AND d.student_id = s.id
                AND d.document_type = 'PHOTO' AND d.deleted_at IS NULL) AS photo_key
       FROM edu.students s
       LEFT JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
       LEFT JOIN edu.sections sec ON sec.institute_id = s.institute_id AND sec.id = s.section_id
       LEFT JOIN edu.courses c ON c.institute_id = s.institute_id AND c.id = s.course_id
       LEFT JOIN edu.batches b ON b.institute_id = s.institute_id AND b.id = s.batch_id
       LEFT JOIN edu.academic_sessions ses ON ses.institute_id = s.institute_id AND ses.id = s.academic_session_id
      WHERE ${where}
      ORDER BY NULLIF(regexp_replace(s.roll_number, '[^0-9]', '', 'g'), '')::numeric NULLS LAST, s.full_name
      LIMIT 500`,
    params,
  );
};
