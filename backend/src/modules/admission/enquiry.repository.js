import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

// Tenant store. RLS: institute policy plus branch scope (from the class or course of interest, else the
// branch the enquiry was taken in). Follow-ups are append-only.

const ENQUIRY_SELECT = `
  SELECT e.id, e.student_name AS "studentName", e.guardian_name AS "guardianName", e.phone, e.email,
         e.standard_id AS "standardId", e.course_id AS "courseId", COALESCE(st.name, co.name) AS "interestedIn",
         e.source, e.status, e.counsellor_member_id AS "counsellorMemberId", cu.full_name AS "counsellorName",
         to_char(e.next_follow_up_on, 'YYYY-MM-DD') AS "nextFollowUpOn", e.notes, e.lost_reason AS "lostReason",
         e.admission_request_id AS "admissionRequestId", e.version, e.created_at AS "createdAt",
         e.updated_at AS "updatedAt"
    FROM edu.admission_enquiries e
    LEFT JOIN edu.standards st ON st.institute_id = e.institute_id AND st.id = e.standard_id
    LEFT JOIN edu.courses co ON co.institute_id = e.institute_id AND co.id = e.course_id
    LEFT JOIN edu.institute_members cm ON cm.institute_id = e.institute_id AND cm.id = e.counsellor_member_id
    LEFT JOIN edu.users cu ON cu.id = cm.user_id`;

const SORTS = {
  createdAt: 'e.created_at',
  nextFollowUpOn: 'e.next_follow_up_on',
  studentName: 'lower(e.student_name)',
};
export const OPEN_STATUSES = Object.freeze(['NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP']);

class EnquiryRepository {
  /** `due`: TODAY (follow-up today), OVERDUE (before today) or UPCOMING (after today); `today` is the India date. */
  async paginate(instituteId, query, today) {
    const { page, limit, offset } = normalizePagination(query);
    const params = [
      instituteId,
      query.status ?? null,
      query.source ?? null,
      query.counsellorMemberId ?? null,
      query.due ?? null,
      today,
      query.search ? `%${query.search.replace(/[%_\\]/g, '\\$&')}%` : null,
      query.open ?? false,
    ];
    const where = `
      WHERE e.institute_id = $1 AND e.deleted_at IS NULL
        AND ($2::text IS NULL OR e.status = $2) AND ($3::text IS NULL OR e.source = $3)
        AND ($4::uuid IS NULL OR e.counsellor_member_id = $4)
        AND ($5::text IS NULL
             OR ($5 = 'TODAY' AND e.next_follow_up_on = $6::date)
             OR ($5 = 'OVERDUE' AND e.next_follow_up_on < $6::date)
             OR ($5 = 'UPCOMING' AND e.next_follow_up_on > $6::date))
        AND ($7::text IS NULL OR e.student_name ILIKE $7 OR e.guardian_name ILIKE $7 OR e.phone ILIKE $7)
        AND (NOT $8::boolean OR e.status IN ('NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP'))`;
    const order = `${SORTS[query.sortBy] ?? SORTS.createdAt} ${query.sortOrder === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`;
    const [rows, total] = await Promise.all([
      queryRows(`${ENQUIRY_SELECT} ${where} ORDER BY ${order}, e.id LIMIT ${limit} OFFSET ${offset}`, params),
      queryOne(`SELECT count(*)::int AS total FROM edu.admission_enquiries e ${where}`, params),
    ]);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  findById(instituteId, id) {
    return queryOne(`${ENQUIRY_SELECT} WHERE e.institute_id = $1 AND e.id = $2 AND e.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  lock(instituteId, id) {
    return queryOne(
      `SELECT id, status, version FROM edu.admission_enquiries
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [instituteId, id],
    );
  }

  /** An open enquiry with the same phone number (to avoid duplicates). */
  findOpenByPhone(instituteId, phone, excludeId = null) {
    return queryOne(
      `SELECT id, student_name AS "studentName" FROM edu.admission_enquiries
        WHERE institute_id = $1 AND phone = $2 AND deleted_at IS NULL AND ($3::uuid IS NULL OR id <> $3)
          AND status IN ('NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP')
        LIMIT 1`,
      [instituteId, phone, excludeId],
    );
  }

  insert(instituteId, values, createdBy) {
    return queryOne(
      `INSERT INTO edu.admission_enquiries
         (institute_id, student_name, guardian_name, phone, email, standard_id, course_id, source,
          counsellor_member_id, next_follow_up_on, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [
        instituteId,
        values.studentName,
        values.guardianName || null,
        values.phone,
        values.email || null,
        values.standardId ?? null,
        values.courseId ?? null,
        values.source,
        values.counsellorMemberId ?? null,
        values.nextFollowUpOn ?? null,
        values.notes || null,
        createdBy,
      ],
    );
  }

  update(instituteId, id, version, v) {
    return queryOne(
      `UPDATE edu.admission_enquiries
          SET student_name = $4, guardian_name = $5, phone = $6, email = $7, standard_id = $8, course_id = $9,
              source = $10, counsellor_member_id = $11, next_follow_up_on = $12, notes = $13,
              status = $14, lost_reason = $15, admission_request_id = $16, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [
        instituteId,
        id,
        version,
        v.studentName,
        v.guardianName || null,
        v.phone,
        v.email || null,
        v.standardId ?? null,
        v.courseId ?? null,
        v.source,
        v.counsellorMemberId ?? null,
        v.nextFollowUpOn ?? null,
        v.notes || null,
        v.status,
        v.lostReason || null,
        v.admissionRequestId ?? null,
      ],
    );
  }

  archive(instituteId, id, version) {
    return queryOne(
      `UPDATE edu.admission_enquiries SET deleted_at = now(), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, id, version],
    );
  }

  // Follow-ups -----------------------------------------------------------------

  listFollowUps(instituteId, enquiryId) {
    return queryRows(
      `SELECT f.id, f.channel, f.note, f.status_after AS "statusAfter",
              to_char(f.next_follow_up_on, 'YYYY-MM-DD') AS "nextFollowUpOn", f.created_at AS "createdAt",
              u.full_name AS "byName"
         FROM edu.enquiry_follow_ups f
         LEFT JOIN edu.institute_members m ON m.institute_id = f.institute_id AND m.id = f.member_id
         LEFT JOIN edu.users u ON u.id = m.user_id
        WHERE f.institute_id = $1 AND f.enquiry_id = $2
        ORDER BY f.created_at DESC`,
      [instituteId, enquiryId],
    );
  }

  insertFollowUp(instituteId, values) {
    return queryOne(
      `INSERT INTO edu.enquiry_follow_ups
         (institute_id, enquiry_id, channel, note, status_after, next_follow_up_on, member_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        instituteId,
        values.enquiryId,
        values.channel,
        values.note,
        values.statusAfter,
        values.nextFollowUpOn ?? null,
        values.memberId,
      ],
    );
  }

  // Dashboard ------------------------------------------------------------------

  /** Open enquiries and their follow-ups due today or overdue (all, or one counsellor's). */
  summary(instituteId, today, counsellorMemberId = null) {
    return queryOne(
      `SELECT count(*)::int AS open,
              count(*) FILTER (WHERE next_follow_up_on = $2::date)::int AS "dueToday",
              count(*) FILTER (WHERE next_follow_up_on < $2::date)::int AS overdue,
              count(*) FILTER (WHERE status = 'NEW')::int AS "new"
         FROM edu.admission_enquiries
        WHERE institute_id = $1 AND deleted_at IS NULL
          AND status IN ('NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP')
          AND ($3::uuid IS NULL OR counsellor_member_id = $3)`,
      [instituteId, today, counsellorMemberId],
    );
  }
}

export const enquiryRepository = new EnquiryRepository();
