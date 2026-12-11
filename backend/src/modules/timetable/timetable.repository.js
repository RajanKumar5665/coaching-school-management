import { queryOne, queryRows } from '../../database/query.js';

// Tenant store, RLS-bound to the institute and the caller's branch scope.

const ENTRY_SELECT = `
  SELECT e.id, e.section_id AS "sectionId", e.batch_id AS "batchId", e.day_of_week AS "dayOfWeek",
         to_char(e.starts_at, 'HH24:MI') AS "startsAt", to_char(e.ends_at, 'HH24:MI') AS "endsAt",
         e.subject_id AS "subjectId", sub.name AS "subjectName",
         e.teacher_id AS "teacherId", u.full_name AS "teacherName", e.room, e.version,
         COALESCE(st.name || ' – ' || sec.name, c.name || ' – ' || b.name) AS "groupName"
    FROM edu.timetable_entries e
    JOIN edu.subjects sub ON sub.institute_id = e.institute_id AND sub.id = e.subject_id
    LEFT JOIN edu.teachers t ON t.institute_id = e.institute_id AND t.id = e.teacher_id
    LEFT JOIN edu.institute_members m ON m.institute_id = t.institute_id AND m.id = t.member_id
    LEFT JOIN edu.users u ON u.id = m.user_id
    LEFT JOIN edu.sections sec ON sec.institute_id = e.institute_id AND sec.id = e.section_id
    LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
    LEFT JOIN edu.batches b ON b.institute_id = e.institute_id AND b.id = e.batch_id
    LEFT JOIN edu.courses c ON c.institute_id = b.institute_id AND c.id = b.course_id`;

const ORDER = 'ORDER BY e.day_of_week, e.starts_at, e.ends_at';

class TimetableRepository {
  listForGroup(instituteId, { sectionId = null, batchId = null }) {
    return queryRows(
      `${ENTRY_SELECT}
        WHERE e.institute_id = $1 AND e.section_id IS NOT DISTINCT FROM $2 AND e.batch_id IS NOT DISTINCT FROM $3
        ${ORDER}`,
      [instituteId, sectionId, batchId],
    );
  }

  /** A teacher's week (or one day), across the classes visible to the caller. */
  listForTeacher(instituteId, teacherId, dayOfWeek = null) {
    return queryRows(
      `${ENTRY_SELECT}
        WHERE e.institute_id = $1 AND e.teacher_id = $2 AND ($3::smallint IS NULL OR e.day_of_week = $3)
        ${ORDER}`,
      [instituteId, teacherId, dayOfWeek],
    );
  }

  findById(instituteId, id) {
    return queryOne(`${ENTRY_SELECT} WHERE e.institute_id = $1 AND e.id = $2`, [instituteId, id]);
  }

  /** Serialises timetable writes of one institute, so two overlapping periods can't both pass the check. */
  lock(instituteId) {
    return queryOne(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`timetable:${instituteId}`]);
  }

  /**
   * Periods overlapping [startsAt, endsAt) on that day that use the same class or batch, the same teacher, or
   * the same room in the same branch. Run with the branch scope lifted: a teacher may work in several branches.
   */
  conflicts(instituteId, { excludeId, sectionId, batchId, teacherId, room, branchId, dayOfWeek, startsAt, endsAt }) {
    return queryRows(
      `SELECT CASE WHEN e.section_id = $3 OR e.batch_id = $4 THEN 'GROUP'
                   WHEN e.teacher_id = $5 THEN 'TEACHER'
                   ELSE 'ROOM' END AS kind,
              to_char(e.starts_at, 'HH24:MI') AS "startsAt", to_char(e.ends_at, 'HH24:MI') AS "endsAt"
         FROM edu.timetable_entries e
        WHERE e.institute_id = $1 AND ($2::uuid IS NULL OR e.id <> $2)
          AND e.day_of_week = $8 AND e.starts_at < $10::time AND e.ends_at > $9::time
          AND (e.section_id = $3 OR e.batch_id = $4 OR e.teacher_id = $5
               OR ($6::text IS NOT NULL AND lower(e.room) = lower($6) AND e.branch_id = $7))
        ORDER BY e.starts_at`,
      [instituteId, excludeId, sectionId, batchId, teacherId, room, branchId, dayOfWeek, startsAt, endsAt],
    );
  }

  async insert(instituteId, values, createdBy) {
    return queryOne(
      `INSERT INTO edu.timetable_entries
         (institute_id, section_id, batch_id, day_of_week, starts_at, ends_at, subject_id, teacher_id, room, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        instituteId,
        values.sectionId ?? null,
        values.batchId ?? null,
        values.dayOfWeek,
        values.startsAt,
        values.endsAt,
        values.subjectId,
        values.teacherId ?? null,
        values.room ?? null,
        createdBy,
      ],
    );
  }

  async update(instituteId, id, version, values) {
    return queryOne(
      `UPDATE edu.timetable_entries
          SET day_of_week = $4, starts_at = $5, ends_at = $6, subject_id = $7, teacher_id = $8, room = $9,
              version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3
        RETURNING id`,
      [
        instituteId,
        id,
        version,
        values.dayOfWeek,
        values.startsAt,
        values.endsAt,
        values.subjectId,
        values.teacherId ?? null,
        values.room ?? null,
      ],
    );
  }

  async remove(instituteId, id, version) {
    return queryOne(
      `DELETE FROM edu.timetable_entries WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING id`,
      [instituteId, id, version],
    );
  }
}

export const timetableRepository = new TimetableRepository();
