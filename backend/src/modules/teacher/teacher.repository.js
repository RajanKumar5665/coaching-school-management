import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { TEACHER_SORTABLE } from './teacher.constants.js';

export const teacherMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'member_id',
    'employee_code',
    'qualification',
    'specialization',
    'joining_date',
    'department_id',
    'designation_id',
    'status',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  hidden: ['deletedAt'],
});

const leaveMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'teacher_id',
    'from_date',
    'to_date',
    'reason',
    'status',
    'decision_note',
    'decided_by',
    'decided_at',
    'version',
    'created_at',
    'updated_at',
  ],
});

const TEACHER_SELECT = `
  SELECT t.*, u.full_name, u.email, u.phone, m.custom_permissions, m.status AS member_status,
         dep.name AS department_name, des.name AS designation_name
  FROM edu.teachers t
  JOIN edu.institute_members m ON m.institute_id = t.institute_id AND m.id = t.member_id
  JOIN edu.users u ON u.id = m.user_id
  LEFT JOIN edu.departments dep ON dep.institute_id = t.institute_id AND dep.id = t.department_id
  LEFT JOIN edu.designations des ON des.institute_id = t.institute_id AND des.id = t.designation_id`;

const toTeacher = (row) =>
  row && {
    ...teacherMapper.toEntity(row),
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    customPermissions: row.custom_permissions,
    memberStatus: row.member_status,
    departmentName: row.department_name ?? null,
    designationName: row.designation_name ?? null,
  };

const escapeLike = (value) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

class TeacherRepository {
  async create({ instituteId, memberId, qualification, specialization, joiningDate, departmentId, designationId }) {
    const row = await queryOne(
      `INSERT INTO edu.teachers
         (institute_id, member_id, employee_code, qualification, specialization, joining_date, department_id, designation_id)
       VALUES ($1, $2, '', $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        instituteId,
        memberId,
        qualification ?? null,
        specialization ?? null,
        joiningDate ?? null,
        departmentId ?? null,
        designationId ?? null,
      ],
    );
    return teacherMapper.toEntity(row);
  }

  async findById(instituteId, teacherId) {
    const row = await queryOne(`${TEACHER_SELECT} WHERE t.institute_id = $1 AND t.id = $2 AND t.deleted_at IS NULL`, [
      instituteId,
      teacherId,
    ]);
    return toTeacher(row);
  }

  async findByMemberId(instituteId, memberId) {
    const row = await queryOne(
      `${TEACHER_SELECT} WHERE t.institute_id = $1 AND t.member_id = $2 AND t.deleted_at IS NULL`,
      [instituteId, memberId],
    );
    return toTeacher(row);
  }

  async paginate(instituteId, { page, limit, sortBy, sortOrder, search, status, departmentId }) {
    const pg = normalizePagination({ page, limit });
    const params = [instituteId];
    const where = ['t.institute_id = $1', 't.deleted_at IS NULL'];
    if (status) {
      params.push(status);
      where.push(`t.status = $${params.length}`);
    }
    if (departmentId) {
      params.push(departmentId);
      where.push(`t.department_id = $${params.length}`);
    }
    if (search) {
      params.push(`%${escapeLike(search)}%`);
      where.push(`(u.full_name ILIKE $${params.length} OR t.employee_code ILIKE $${params.length})`);
    }
    params.push(pg.limit, pg.offset);
    const rows = await queryRows(
      `${TEACHER_SELECT.replace('SELECT t.*', 'SELECT t.*, COUNT(*) OVER() AS _total_count')}
       WHERE ${where.join(' AND ')}
       ${buildOrderBy(sortBy, sortOrder, TEACHER_SORTABLE, 'createdAt')}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      items: rows.map(toTeacher),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  async update(instituteId, teacherId, changes, version) {
    const fields = {
      qualification: 'qualification',
      specialization: 'specialization',
      joiningDate: 'joining_date',
      departmentId: 'department_id',
      designationId: 'designation_id',
      status: 'status',
    };
    const sets = [];
    const params = [instituteId, teacherId, version];
    for (const [key, col] of Object.entries(fields)) {
      if (changes[key] !== undefined) {
        params.push(changes[key]);
        sets.push(`${col} = $${params.length}`);
      }
    }
    const row = await queryOne(
      `UPDATE edu.teachers SET ${[...sets, 'version = version + 1', 'updated_at = now()'].join(', ')}
       WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
       RETURNING *`,
      params,
    );
    return teacherMapper.toEntity(row);
  }

  // Allocations -------------------------------------------------------------

  async listAllocations(instituteId, teacherId) {
    return queryRows(
      `SELECT fa.id, fa.subject_id AS "subjectId", sub.name AS "subjectName",
              fa.section_id AS "sectionId", fa.batch_id AS "batchId",
              COALESCE(st.name || ' – ' || sec.name, c.name || ' – ' || b.name) AS "groupName"
       FROM edu.faculty_allocations fa
       JOIN edu.subjects sub ON sub.institute_id = fa.institute_id AND sub.id = fa.subject_id
       LEFT JOIN edu.sections sec ON sec.institute_id = fa.institute_id AND sec.id = fa.section_id
       LEFT JOIN edu.standards st ON st.institute_id = sec.institute_id AND st.id = sec.standard_id
       LEFT JOIN edu.batches b ON b.institute_id = fa.institute_id AND b.id = fa.batch_id
       LEFT JOIN edu.courses c ON c.institute_id = b.institute_id AND c.id = b.course_id
       WHERE fa.institute_id = $1 AND fa.teacher_id = $2
       ORDER BY sub.name`,
      [instituteId, teacherId],
    );
  }

  async createAllocation({ instituteId, teacherId, subjectId, sectionId = null, batchId = null }) {
    return queryOne(
      `INSERT INTO edu.faculty_allocations (institute_id, teacher_id, subject_id, section_id, batch_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, teacher_id AS "teacherId", subject_id AS "subjectId", section_id AS "sectionId", batch_id AS "batchId"`,
      [instituteId, teacherId, subjectId, sectionId, batchId],
    );
  }

  /** Inserts the allocation unless it exists; returns the new row, or null when it was already there. */
  async ensureAllocation({ instituteId, teacherId, subjectId, sectionId = null, batchId = null }) {
    return queryOne(
      `INSERT INTO edu.faculty_allocations (institute_id, teacher_id, subject_id, section_id, batch_id)
       SELECT $1, $2, $3, $4, $5
        WHERE NOT EXISTS (
          SELECT 1 FROM edu.faculty_allocations
           WHERE institute_id = $1 AND teacher_id = $2 AND subject_id = $3
             AND section_id IS NOT DISTINCT FROM $4 AND batch_id IS NOT DISTINCT FROM $5)
       RETURNING id`,
      [instituteId, teacherId, subjectId, sectionId, batchId],
    );
  }

  async deleteAllocation(instituteId, teacherId, allocationId) {
    return queryOne(
      `DELETE FROM edu.faculty_allocations WHERE institute_id = $1 AND teacher_id = $2 AND id = $3 RETURNING id`,
      [instituteId, teacherId, allocationId],
    );
  }

  /** Whether the member teaches this subject in the section or batch, or is the section's class teacher. */
  async teachesInGroup(instituteId, memberId, subjectId, { sectionId = null, batchId = null }) {
    const row = await queryOne(
      `SELECT EXISTS (
                SELECT 1 FROM edu.faculty_allocations fa
                  JOIN edu.teachers t ON t.institute_id = fa.institute_id AND t.id = fa.teacher_id
                 WHERE fa.institute_id = $1 AND t.member_id = $2 AND fa.subject_id = $3
                   AND fa.section_id IS NOT DISTINCT FROM $4 AND fa.batch_id IS NOT DISTINCT FROM $5
                   AND t.deleted_at IS NULL AND t.status <> 'INACTIVE')
              OR EXISTS (
                SELECT 1 FROM edu.sections s
                  JOIN edu.teachers t ON t.institute_id = s.institute_id AND t.id = s.class_teacher_id
                 WHERE s.institute_id = $1 AND s.id = $4 AND t.member_id = $2 AND s.deleted_at IS NULL
                   AND t.deleted_at IS NULL AND t.status <> 'INACTIVE') AS ok`,
      [instituteId, memberId, subjectId, sectionId, batchId],
    );
    return row.ok;
  }

  async allocatedGroupsForMember(instituteId, memberId) {
    const rows = await queryRows(
      `SELECT DISTINCT fa.section_id, fa.batch_id
       FROM edu.faculty_allocations fa
       JOIN edu.teachers t ON t.institute_id = fa.institute_id AND t.id = fa.teacher_id
       WHERE fa.institute_id = $1 AND t.member_id = $2 AND t.deleted_at IS NULL AND t.status <> 'INACTIVE'
       UNION
       -- A class teacher looks after their whole section, even without a subject in it.
       SELECT s.id, NULL::uuid
       FROM edu.sections s
       JOIN edu.teachers t ON t.institute_id = s.institute_id AND t.id = s.class_teacher_id
       WHERE s.institute_id = $1 AND t.member_id = $2 AND s.deleted_at IS NULL
         AND t.deleted_at IS NULL AND t.status <> 'INACTIVE'`,
      [instituteId, memberId],
    );
    return {
      sectionIds: rows.filter((r) => r.section_id).map((r) => r.section_id),
      batchIds: rows.filter((r) => r.batch_id).map((r) => r.batch_id),
    };
  }

  // Leaves -----------------------------------------------------------------

  async createLeave({ instituteId, teacherId, fromDate, toDate, reason }) {
    const row = await queryOne(
      `INSERT INTO edu.teacher_leaves (institute_id, teacher_id, from_date, to_date, reason)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [instituteId, teacherId, fromDate, toDate, reason],
    );
    return leaveMapper.toEntity(row);
  }

  async paginateLeaves(instituteId, { page, limit, status, teacherId }) {
    const pg = normalizePagination({ page, limit });
    const params = [instituteId, status ?? null, teacherId ?? null, pg.limit, pg.offset];
    const rows = await queryRows(
      `SELECT l.*, u.full_name AS teacher_name, COUNT(*) OVER() AS _total_count
       FROM edu.teacher_leaves l
       JOIN edu.teachers t ON t.institute_id = l.institute_id AND t.id = l.teacher_id
       JOIN edu.institute_members m ON m.institute_id = t.institute_id AND m.id = t.member_id
       JOIN edu.users u ON u.id = m.user_id
       WHERE l.institute_id = $1
         AND ($2::edu.request_status IS NULL OR l.status = $2)
         AND ($3::uuid IS NULL OR l.teacher_id = $3)
       ORDER BY l.from_date DESC
       LIMIT $4 OFFSET $5`,
      params,
    );
    return {
      items: rows.map((r) => ({ ...leaveMapper.toEntity(r), teacherName: r.teacher_name })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  // Compare-and-set: only PENDING leaves at the expected version can be decided.
  async decideLeave({ instituteId, leaveId, status, note, decidedBy, version }) {
    const row = await queryOne(
      `UPDATE edu.teacher_leaves
       SET status = $3, decision_note = $4, decided_by = $5, decided_at = now(), version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND status = 'PENDING' AND version = $6
       RETURNING *`,
      [instituteId, leaveId, status, note ?? null, decidedBy, version],
    );
    return leaveMapper.toEntity(row);
  }

  // Salaries ---------------------------------------------------------------

  async createSalary({ instituteId, teacherId, salaryMonth, amountPaise, paidOn, note, recordedBy }) {
    return queryOne(
      `INSERT INTO edu.teacher_salaries (institute_id, teacher_id, salary_month, amount_paise, paid_on, note, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, teacher_id AS "teacherId", salary_month AS "salaryMonth", amount_paise AS "amountPaise",
                 paid_on AS "paidOn", note, created_at AS "createdAt"`,
      [instituteId, teacherId, salaryMonth, amountPaise, paidOn ?? null, note ?? null, recordedBy],
    );
  }

  async listSalaries(instituteId, teacherId) {
    return queryRows(
      `SELECT id, salary_month AS "salaryMonth", amount_paise AS "amountPaise", paid_on AS "paidOn", note,
              created_at AS "createdAt"
       FROM edu.teacher_salaries WHERE institute_id = $1 AND teacher_id = $2
       ORDER BY salary_month DESC LIMIT 60`,
      [instituteId, teacherId],
    );
  }

  async countByStatus(instituteId) {
    return queryOne(
      `SELECT COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
              COUNT(*) FILTER (WHERE status = 'ON_LEAVE')::int AS on_leave
       FROM edu.teachers WHERE institute_id = $1 AND deleted_at IS NULL`,
      [instituteId],
    );
  }

  async countPendingLeaves(instituteId) {
    const row = await queryOne(
      `SELECT COUNT(*)::int AS n FROM edu.teacher_leaves WHERE institute_id = $1 AND status = 'PENDING'`,
      [instituteId],
    );
    return row.n;
  }
}

export const teacherRepository = new TeacherRepository();
