import { BaseRepository } from '../../database/base-repository.js';
import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

const common = ['id', 'institute_id', 'version', 'created_at', 'updated_at', 'deleted_at'];

const make = (table, columns, sortable) =>
  new BaseRepository({
    table: `edu.${table}`,
    mapper: createMapper({ columns: [...common, ...columns], hidden: ['deletedAt'] }),
    softDelete: true,
    versioned: true,
    sortable: { createdAt: 'created_at', name: 'name', ...sortable },
  });

export const academicRepositories = Object.freeze({
  sessions: make('academic_sessions', ['name', 'starts_on', 'ends_on', 'is_current'], { startsOn: 'starts_on' }),
  standards: make('standards', ['name', 'display_order'], { displayOrder: 'display_order' }),
  sections: make('sections', ['standard_id', 'name', 'capacity', 'class_teacher_id'], {}),
  courses: make('courses', ['name', 'code', 'description', 'duration_months'], {}),
  batches: make('batches', ['course_id', 'name', 'start_time', 'end_time', 'days_of_week', 'capacity'], {}),
  subjects: make('subjects', ['name', 'code', 'standard_id', 'course_id'], {}),
});

// Only one current session per institute: clear the flag before setting it elsewhere.
export const clearCurrentSession = async (instituteId, exceptId = null) =>
  queryRows(
    `UPDATE edu.academic_sessions
     SET is_current = false, version = version + 1, updated_at = now()
     WHERE institute_id = $1 AND is_current AND deleted_at IS NULL AND ($2::uuid IS NULL OR id <> $2)
     RETURNING id`,
    [instituteId, exceptId],
  );

// Existence checks other modules use to validate references (tenant RLS also applies).
export const findLiveIds = async (table, instituteId, ids) => {
  const rows = await queryRows(
    `SELECT id FROM edu.${table} WHERE institute_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL`,
    [instituteId, ids],
  );
  return new Set(rows.map((r) => r.id));
};

export const findSectionWithStandard = async (instituteId, sectionId) =>
  queryOne(
    `SELECT s.id, s.name, s.standard_id, st.name AS standard_name, st.display_order
     FROM edu.sections s JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
     WHERE s.institute_id = $1 AND s.id = $2 AND s.deleted_at IS NULL`,
    [instituteId, sectionId],
  );

/** The branch a section or batch belongs to (null when not visible). */
export const findGroupBranchId = async (instituteId, { sectionId, batchId }) =>
  (
    await queryOne(
      sectionId
        ? `SELECT branch_id FROM edu.sections WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`
        : `SELECT branch_id FROM edu.batches WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [instituteId, sectionId ?? batchId],
    )
  )?.branch_id ?? null;

export const findBatchWithCourse = async (instituteId, batchId) =>
  queryOne(
    `SELECT b.id, b.name, b.course_id, c.name AS course_name
     FROM edu.batches b JOIN edu.courses c ON c.institute_id = b.institute_id AND c.id = b.course_id
     WHERE b.institute_id = $1 AND b.id = $2 AND b.deleted_at IS NULL`,
    [instituteId, batchId],
  );
