import { queryOne, queryRows } from '../../database/query.js';

// Tenant store. RLS: institute policy plus a branch policy (an event of one branch, or of every branch when
// branch_id is NULL; only members with every branch in scope may write institute-wide events).

const EVENT_SELECT = `
  SELECT e.id, e.branch_id AS "branchId", b.name AS "branchName", e.academic_session_id AS "academicSessionId",
         e.title, e.kind, to_char(e.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(e.ends_on, 'YYYY-MM-DD') AS "endsOn",
         e.description, e.version, e.created_at AS "createdAt"
    FROM edu.calendar_events e
    LEFT JOIN edu.branches b ON b.institute_id = e.institute_id AND b.id = e.branch_id`;

// Days without classes: attendance can't be marked.
export const CLOSED_KINDS = Object.freeze(['HOLIDAY', 'VACATION']);

class CalendarRepository {
  list(instituteId, { from, to, kind = null }) {
    return queryRows(
      `${EVENT_SELECT}
        WHERE e.institute_id = $1 AND e.deleted_at IS NULL AND e.ends_on >= $2 AND e.starts_on <= $3
          AND ($4::text IS NULL OR e.kind = $4)
        ORDER BY e.starts_on, e.ends_on, e.title`,
      [instituteId, from, to, kind],
    );
  }

  findById(instituteId, id) {
    return queryOne(`${EVENT_SELECT} WHERE e.institute_id = $1 AND e.id = $2 AND e.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  insert(instituteId, values, createdBy) {
    return queryOne(
      `INSERT INTO edu.calendar_events
         (institute_id, branch_id, academic_session_id, title, kind, starts_on, ends_on, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        instituteId,
        values.branchId ?? null,
        values.academicSessionId ?? null,
        values.title,
        values.kind,
        values.startsOn,
        values.endsOn,
        values.description ?? null,
        createdBy,
      ],
    );
  }

  update(instituteId, id, version, values) {
    return queryOne(
      `UPDATE edu.calendar_events
          SET branch_id = $4, academic_session_id = $5, title = $6, kind = $7, starts_on = $8, ends_on = $9,
              description = $10, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [
        instituteId,
        id,
        version,
        values.branchId ?? null,
        values.academicSessionId ?? null,
        values.title,
        values.kind,
        values.startsOn,
        values.endsOn,
        values.description ?? null,
      ],
    );
  }

  archive(instituteId, id, version) {
    return queryOne(
      `UPDATE edu.calendar_events SET deleted_at = now(), version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
        RETURNING id`,
      [instituteId, id, version],
    );
  }

  /** A holiday or vacation covering `date` for the branch (or for every branch). */
  findClosure(instituteId, date, branchId) {
    return queryOne(
      `SELECT title, kind FROM edu.calendar_events
        WHERE institute_id = $1 AND deleted_at IS NULL AND kind = ANY ($4::text[])
          AND $2::date BETWEEN starts_on AND ends_on AND (branch_id IS NULL OR branch_id = $3)
        ORDER BY starts_on LIMIT 1`,
      [instituteId, date, branchId, CLOSED_KINDS],
    );
  }
}

export const calendarRepository = new CalendarRepository();
