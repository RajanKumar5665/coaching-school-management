import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

// Tenant store. RLS: institute policy plus the calendar-style branch policy (institute-wide notices have
// branch_id NULL and only all-branch members may write them).

const TARGET_LABEL = `
  CASE n.audience
    WHEN 'ALL' THEN COALESCE('All students of ' || br.name, 'All students')
    WHEN 'STANDARD' THEN st.name
    WHEN 'SECTION' THEN sst.name || ' – ' || sec.name
    WHEN 'COURSE' THEN co.name
    WHEN 'BATCH' THEN bco.name || ' – ' || ba.name
  END`;

const SELECT = `
  SELECT n.id, n.audience, n.branch_id AS "branchId", n.standard_id AS "standardId", n.section_id AS "sectionId",
         n.course_id AS "courseId", n.batch_id AS "batchId", ${TARGET_LABEL} AS "audienceLabel",
         n.title, n.body, n.pinned, n.publish_at AS "publishAt", to_char(n.expires_on, 'YYYY-MM-DD') AS "expiresOn",
         n.status, n.created_by_member_id AS "createdByMemberId", u.full_name AS "createdByName",
         n.version, n.created_at AS "createdAt", n.updated_at AS "updatedAt"
    FROM edu.notices n
    LEFT JOIN edu.branches br ON br.institute_id = n.institute_id AND br.id = n.branch_id
    LEFT JOIN edu.standards st ON st.institute_id = n.institute_id AND st.id = n.standard_id
    LEFT JOIN edu.sections sec ON sec.institute_id = n.institute_id AND sec.id = n.section_id
    LEFT JOIN edu.standards sst ON sst.institute_id = sec.institute_id AND sst.id = sec.standard_id
    LEFT JOIN edu.courses co ON co.institute_id = n.institute_id AND co.id = n.course_id
    LEFT JOIN edu.batches ba ON ba.institute_id = n.institute_id AND ba.id = n.batch_id
    LEFT JOIN edu.courses bco ON bco.institute_id = ba.institute_id AND bco.id = ba.course_id
    LEFT JOIN edu.users u
      ON u.id = CASE WHEN n.created_by ~ '^user:[0-9a-f-]{36}$' THEN substring(n.created_by FROM 6)::uuid END`;

const TARGET_TABLES = Object.freeze({
  STANDARD: 'standards',
  SECTION: 'sections',
  COURSE: 'courses',
  BATCH: 'batches',
});

class NoticeRepository {
  /** Branch of a class, section, course or batch (null when it does not exist or is archived). */
  targetBranch(instituteId, audience, targetId) {
    return queryOne(
      `SELECT branch_id AS "branchId" FROM edu.${TARGET_TABLES[audience]}
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [instituteId, targetId],
    );
  }

  insert(instituteId, v) {
    return queryOne(
      `INSERT INTO edu.notices
         (institute_id, branch_id, audience, standard_id, section_id, course_id, batch_id, title, body, pinned,
          publish_at, expires_on, created_by_member_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, now()), $12, $13, $14)
       RETURNING id`,
      [
        instituteId,
        v.branchId,
        v.audience,
        v.standardId ?? null,
        v.sectionId ?? null,
        v.courseId ?? null,
        v.batchId ?? null,
        v.title,
        v.body,
        v.pinned,
        v.publishAt ?? null,
        v.expiresOn ?? null,
        v.createdByMemberId,
        v.createdBy,
      ],
    );
  }

  findById(instituteId, id) {
    return queryOne(`${SELECT} WHERE n.institute_id = $1 AND n.id = $2`, [instituteId, id]);
  }

  async paginate(instituteId, query, { createdByMemberId = null } = {}) {
    const { page, limit, offset } = normalizePagination(query);
    const params = [
      instituteId,
      query.status ?? null,
      query.audience ?? null,
      query.search ? `%${query.search.toLowerCase()}%` : null,
      createdByMemberId,
    ];
    const where = `
      WHERE n.institute_id = $1 AND ($2::text IS NULL OR n.status = $2) AND ($3::text IS NULL OR n.audience = $3)
        AND ($4::text IS NULL OR lower(n.title) LIKE $4 OR lower(n.body) LIKE $4)
        AND ($5::uuid IS NULL OR n.created_by_member_id = $5)`;
    const direction = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const [rows, total] = await Promise.all([
      queryRows(
        `${SELECT} ${where} ORDER BY n.status = 'PUBLISHED' DESC, n.pinned DESC, n.publish_at ${direction}, n.id
          LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      queryOne(`SELECT count(*)::int AS total FROM edu.notices n ${where}`, params),
    ]);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  update(instituteId, id, version, { title, body, pinned, expiresOn }, hasExpiry) {
    return queryOne(
      `UPDATE edu.notices
          SET title = COALESCE($4, title), body = COALESCE($5, body), pinned = COALESCE($6, pinned),
              expires_on = CASE WHEN $7 THEN $8::date ELSE expires_on END, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND status = 'PUBLISHED'
        RETURNING id`,
      [instituteId, id, version, title ?? null, body ?? null, pinned ?? null, hasExpiry, expiresOn ?? null],
    );
  }

  archive(instituteId, id, version) {
    return queryOne(
      `UPDATE edu.notices SET status = 'ARCHIVED', version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND status = 'PUBLISHED'
        RETURNING id`,
      [instituteId, id, version],
    );
  }

  /**
   * Notices a student sees now: published, already out, not expired (India date), and addressed to all
   * students (of their branch or of every branch), their class, section, course or one of their batches.
   */
  forStudent(instituteId, student, { limit = 50 } = {}) {
    return queryRows(
      `${SELECT}
        WHERE n.institute_id = $1 AND n.status = 'PUBLISHED' AND n.publish_at <= now()
          AND (n.expires_on IS NULL OR n.expires_on >= (now() AT TIME ZONE 'Asia/Kolkata')::date)
          AND (   (n.audience = 'ALL' AND (n.branch_id IS NULL OR n.branch_id = $2))
               OR (n.audience = 'STANDARD' AND n.standard_id = $3)
               OR (n.audience = 'SECTION' AND n.section_id = $4)
               OR (n.audience = 'COURSE' AND n.course_id = $5)
               OR (n.audience = 'BATCH' AND n.batch_id = ANY ($6::uuid[])))
        ORDER BY n.pinned DESC, n.publish_at DESC, n.id
        LIMIT ${Number(limit)}`,
      [instituteId, student.branchId, student.standardId, student.sectionId, student.courseId, student.batchIds],
    );
  }
}

export const noticeRepository = new NoticeRepository();
