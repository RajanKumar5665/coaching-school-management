import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

// Tenant store, RLS-bound to the institute and the member's branches. Writes run inside the caller's
// tenant transaction; the guard trigger in tenant/0017 enforces the allowed status changes.

const DOC_SELECT = `
  SELECT d.id, d.document_type AS "documentType", d.student_id AS "studentId", d.status, d.details, d.snapshot,
         d.document_number AS "documentNumber", d.verification_code AS "verificationCode",
         d.requested_by AS "requestedBy", ru.full_name AS "requestedByName", d.submitted_at AS "submittedAt",
         d.decided_by AS "decidedBy", du.full_name AS "decidedByName", d.decided_at AS "decidedAt",
         d.decision_note AS "decisionNote", d.issued_at AS "issuedAt",
         d.cancelled_by AS "cancelledBy", cu.full_name AS "cancelledByName", d.cancelled_at AS "cancelledAt",
         d.cancel_reason AS "cancelReason", d.version, d.created_at AS "createdAt", d.updated_at AS "updatedAt",
         s.full_name AS "studentName", s.student_code AS "studentCode", s.status AS "studentStatus"
    FROM edu.issued_documents d
    JOIN edu.students s ON s.institute_id = d.institute_id AND s.id = d.student_id
    LEFT JOIN edu.users ru ON ru.id = d.requested_by
    LEFT JOIN edu.users du ON du.id = d.decided_by
    LEFT JOIN edu.users cu ON cu.id = d.cancelled_by`;

const SORTS = { createdAt: 'd.created_at', issuedAt: 'd.issued_at', studentName: 'lower(s.full_name)' };

class DocumentRepository {
  async paginate(instituteId, { page, limit, sortBy, sortOrder, status, documentType, studentId, search }) {
    const pg = normalizePagination({ page, limit });
    const params = [instituteId];
    const where = ['d.institute_id = $1'];
    if (status) {
      params.push(status);
      where.push(`d.status = $${params.length}`);
    }
    if (documentType) {
      params.push(documentType);
      where.push(`d.document_type = $${params.length}`);
    }
    if (studentId) {
      params.push(studentId);
      where.push(`d.student_id = $${params.length}`);
    }
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      where.push(
        `(lower(s.full_name) LIKE $${params.length} OR lower(s.student_code) LIKE $${params.length}
          OR lower(COALESCE(d.document_number, '')) LIKE $${params.length})`,
      );
    }
    const order = `${SORTS[sortBy] ?? SORTS.createdAt} ${sortOrder === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, d.id`;
    const total = await queryOne(
      `SELECT count(*)::int AS total FROM edu.issued_documents d
         JOIN edu.students s ON s.institute_id = d.institute_id AND s.id = d.student_id
        WHERE ${where.join(' AND ')}`,
      params,
    );
    const items = await queryRows(
      `${DOC_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order}
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset],
    );
    return { items, pagination: buildPaginationMeta({ ...pg, total: total.total }) };
  }

  /** Documents by status, for the counters on the list. */
  countsByStatus(instituteId) {
    return queryRows(
      `SELECT status, count(*)::int AS count FROM edu.issued_documents WHERE institute_id = $1 GROUP BY status`,
      [instituteId],
    );
  }

  findById(instituteId, id) {
    return queryOne(`${DOC_SELECT} WHERE d.institute_id = $1 AND d.id = $2`, [instituteId, id]);
  }

  /** A student's issued (and later cancelled) certificates, for the student portal. */
  issuedForStudent(instituteId, studentId) {
    return queryRows(
      `SELECT d.id, d.document_type AS "documentType", d.status, d.document_number AS "documentNumber",
              d.verification_code AS "verificationCode", d.issued_at AS "issuedAt", d.cancelled_at AS "cancelledAt",
              d.cancel_reason AS "cancelReason"
         FROM edu.issued_documents d
        WHERE d.institute_id = $1 AND d.student_id = $2 AND d.snapshot IS NOT NULL
          AND d.status IN ('ISSUED', 'CANCELLED')
        ORDER BY d.issued_at DESC, d.id`,
      [instituteId, studentId],
    );
  }

  /** Locks the row for a status change (FOR UPDATE OF d: students and users are only read). */
  lock(instituteId, id) {
    return queryOne(`${DOC_SELECT} WHERE d.institute_id = $1 AND d.id = $2 FOR UPDATE OF d`, [instituteId, id]);
  }

  insert(instituteId, { documentType, studentId, details, requestedBy }) {
    return queryOne(
      `INSERT INTO edu.issued_documents (institute_id, document_type, student_id, details, requested_by)
       VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
      [instituteId, documentType, studentId, JSON.stringify(details), requestedBy],
    );
  }

  /** Optimistic update: null when the version is stale. `changes` maps column -> value (JSONB as objects). */
  update(instituteId, id, version, changes) {
    const params = [instituteId, id, version];
    const sets = [];
    for (const [column, value] of Object.entries(changes)) {
      const json = value !== null && typeof value === 'object' && !(value instanceof Date);
      params.push(json ? JSON.stringify(value) : value);
      sets.push(`${column} = $${params.length}${json ? '::jsonb' : ''}`);
    }
    return queryOne(
      `UPDATE edu.issued_documents SET ${sets.join(', ')}, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING id, version`,
      params,
    );
  }

  insertEvent(instituteId, { documentId, action, fromStatus = null, toStatus = null, actorId, note = null }) {
    return queryOne(
      `INSERT INTO edu.document_events (institute_id, document_id, action, from_status, to_status, actor_id, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [instituteId, documentId, action, fromStatus, toStatus, actorId, note],
    );
  }

  listEvents(instituteId, documentId) {
    return queryRows(
      `SELECT e.id, e.action, e.from_status AS "fromStatus", e.to_status AS "toStatus", e.actor_id AS "actorId",
              u.full_name AS "actorName", e.note, e.created_at AS "createdAt"
         FROM edu.document_events e
         LEFT JOIN edu.users u ON u.id = e.actor_id
        WHERE e.institute_id = $1 AND e.document_id = $2
        ORDER BY e.created_at, e.id`,
      [instituteId, documentId],
    );
  }

  /** What a certificate prints about the student (names of the class, session and parents included). */
  studentFacts(instituteId, studentId) {
    return queryOne(
      `SELECT s.id, s.full_name AS "fullName", s.student_code AS "studentCode", s.gender,
              to_char(s.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth",
              to_char(s.admission_date, 'YYYY-MM-DD') AS "admissionDate", s.roll_number AS "rollNumber",
              s.status, s.standard_id AS "standardId", s.course_id AS "courseId",
              st.name AS "standardName", sec.name AS "sectionName", c.name AS "courseName", b.name AS "batchName",
              ses.name AS "sessionName",
              (SELECT p.full_name FROM edu.student_parents sp
                 JOIN edu.parents p ON p.institute_id = sp.institute_id AND p.id = sp.parent_id
                WHERE sp.institute_id = s.institute_id AND sp.student_id = s.id AND sp.relation = 'FATHER'
                ORDER BY sp.is_primary DESC, sp.created_at LIMIT 1) AS "fatherName",
              (SELECT p.full_name FROM edu.student_parents sp
                 JOIN edu.parents p ON p.institute_id = sp.institute_id AND p.id = sp.parent_id
                WHERE sp.institute_id = s.institute_id AND sp.student_id = s.id AND sp.relation = 'MOTHER'
                ORDER BY sp.is_primary DESC, sp.created_at LIMIT 1) AS "motherName",
              (SELECT p.full_name FROM edu.student_parents sp
                 JOIN edu.parents p ON p.institute_id = sp.institute_id AND p.id = sp.parent_id
                WHERE sp.institute_id = s.institute_id AND sp.student_id = s.id
                  AND sp.relation IN ('GUARDIAN', 'OTHER')
                ORDER BY sp.is_primary DESC, sp.created_at LIMIT 1) AS "guardianName"
         FROM edu.students s
         LEFT JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
         LEFT JOIN edu.sections sec ON sec.institute_id = s.institute_id AND sec.id = s.section_id
         LEFT JOIN edu.courses c ON c.institute_id = s.institute_id AND c.id = s.course_id
         LEFT JOIN edu.batches b ON b.institute_id = s.institute_id AND b.id = s.batch_id
         LEFT JOIN edu.academic_sessions ses ON ses.institute_id = s.institute_id AND ses.id = s.academic_session_id
        WHERE s.institute_id = $1 AND s.id = $2 AND s.deleted_at IS NULL`,
      [instituteId, studentId],
    );
  }

  /** The student leaves with the transfer certificate: ACTIVE -> TRANSFERRED (other states are kept). */
  markTransferred(instituteId, studentId, reason) {
    return queryOne(
      `UPDATE edu.students SET status = 'TRANSFERRED', status_reason = $3, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND status = 'ACTIVE' AND deleted_at IS NULL RETURNING id`,
      [instituteId, studentId, reason],
    );
  }

  async nextNumber(instituteId, documentType, year) {
    const row = await queryOne(`SELECT edu.next_document_number($1, $2, $3)::text AS value`, [
      instituteId,
      documentType,
      year,
    ]);
    return row.value;
  }

  // Marksheets ------------------------------------------------------------------------------------

  marksheetNumbers(instituteId, resultIds) {
    return queryRows(
      `SELECT exam_result_id AS "resultId", document_number AS "documentNumber"
         FROM edu.marksheet_numbers WHERE institute_id = $1 AND exam_result_id = ANY($2::uuid[])`,
      [instituteId, resultIds],
    );
  }

  insertMarksheetNumber(instituteId, resultId, documentNumber, numberedBy) {
    return queryOne(
      `INSERT INTO edu.marksheet_numbers (institute_id, exam_result_id, document_number, numbered_by)
       VALUES ($1, $2, $3, $4) ON CONFLICT (institute_id, exam_result_id) DO NOTHING
       RETURNING document_number AS "documentNumber"`,
      [instituteId, resultId, documentNumber, numberedBy],
    );
  }

  // Public check ----------------------------------------------------------------------------------

  byVerificationCode(instituteId, code) {
    return queryOne(
      `SELECT d.document_type AS "documentType", d.status, d.document_number AS "documentNumber",
              d.issued_at AS "issuedAt", d.cancelled_at AS "cancelledAt", d.snapshot
         FROM edu.issued_documents d
        WHERE d.institute_id = $1 AND d.verification_code = $2 AND d.issued_at IS NOT NULL`,
      [instituteId, code],
    );
  }
}

export const documentRepository = new DocumentRepository();
