import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { inAnyBatchSql, inBatchSql } from './batch-enrollment.repository.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { STUDENT_MUTABLE_COLUMNS, STUDENT_SORTABLE } from './student.constants.js';

export const studentMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'student_code',
    'user_id',
    'full_name',
    'gender',
    'date_of_birth',
    'email',
    'phone',
    'address',
    'admission_date',
    'academic_session_id',
    'standard_id',
    'section_id',
    'course_id',
    'batch_id',
    'roll_number',
    'status',
    'status_reason',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  hidden: ['deletedAt'],
});

const escapeLike = (value) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

class StudentRepository {
  async create(instituteId, payload) {
    const cols = ['institute_id', 'student_code'];
    const params = [instituteId, ''];
    for (const [key, col] of Object.entries(STUDENT_MUTABLE_COLUMNS)) {
      if (payload[key] !== undefined) {
        cols.push(col);
        params.push(payload[key]);
      }
    }
    const row = await queryOne(
      `INSERT INTO edu.students (${cols.join(', ')})
       VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING *`,
      params,
    );
    return studentMapper.toEntity(row);
  }

  async findById(instituteId, studentId) {
    const row = await queryOne(
      `SELECT * FROM edu.students WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [instituteId, studentId],
    );
    return studentMapper.toEntity(row);
  }

  async countActive(instituteId) {
    const row = await queryOne(
      `SELECT COUNT(*)::int AS total FROM edu.students WHERE institute_id = $1 AND status = 'ACTIVE' AND deleted_at IS NULL`,
      [instituteId],
    );
    return row.total;
  }

  /**
   * scope = { full, sectionIds, batchIds }: teachers only see students in their allocated groups.
   */
  async paginate(instituteId, query, scope) {
    const pg = normalizePagination(query);
    const params = [instituteId];
    const where = ['s.institute_id = $1', 's.deleted_at IS NULL'];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (!scope.full) {
      params.push(scope.sectionIds, scope.batchIds);
      where.push(
        `(s.section_id = ANY($${params.length - 1}::uuid[]) OR ${inAnyBatchSql('s', `$${params.length}::uuid[]`)})`,
      );
    }
    for (const [key, col] of [
      ['standardId', 'standard_id'],
      ['sectionId', 'section_id'],
      ['courseId', 'course_id'],
      ['status', 'status'],
      ['academicSessionId', 'academic_session_id'],
    ]) {
      if (query[key]) add(`s.${col} = ?`, query[key]);
    }
    // A batch filter includes students enrolled in it as an extra batch.
    if (query.batchId) {
      params.push(query.batchId);
      where.push(inBatchSql('s', `$${params.length}::uuid`));
    }
    if (query.search) {
      add(
        '(s.full_name ILIKE ? OR s.student_code ILIKE $X OR s.phone ILIKE $X)'.replaceAll(
          '$X',
          `$${params.length + 1}`,
        ),
        `%${escapeLike(query.search)}%`,
      );
    }
    params.push(pg.limit, pg.offset);
    const rows = await queryRows(
      `SELECT s.*,
              st.name AS standard_name, sec.name AS section_name, c.name AS course_name, b.name AS batch_name,
              COUNT(*) OVER() AS _total_count
       FROM edu.students s
       LEFT JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
       LEFT JOIN edu.sections sec ON sec.institute_id = s.institute_id AND sec.id = s.section_id
       LEFT JOIN edu.courses c ON c.institute_id = s.institute_id AND c.id = s.course_id
       LEFT JOIN edu.batches b ON b.institute_id = s.institute_id AND b.id = s.batch_id
       WHERE ${where.join(' AND ')}
       ${buildOrderBy(query.sortBy, query.sortOrder, STUDENT_SORTABLE, 'createdAt')}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      items: rows.map((r) => ({
        ...studentMapper.toEntity(r),
        standardName: r.standard_name,
        sectionName: r.section_name,
        courseName: r.course_name,
        batchName: r.batch_name,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  async update(instituteId, studentId, changes, version) {
    const sets = [];
    const params = [instituteId, studentId, version];
    for (const [key, col] of Object.entries({
      ...STUDENT_MUTABLE_COLUMNS,
      status: 'status',
      statusReason: 'status_reason',
    })) {
      if (changes[key] !== undefined) {
        params.push(changes[key]);
        sets.push(`${col} = $${params.length}`);
      }
    }
    const row = await queryOne(
      `UPDATE edu.students SET ${[...sets, 'version = version + 1', 'updated_at = now()'].join(', ')}
       WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL
       RETURNING *`,
      params,
    );
    return studentMapper.toEntity(row);
  }

  /** Active students in one section or batch, optionally restricted to given ids. */
  async listActiveInGroup(instituteId, { sectionId = null, batchId = null }, studentIds = null) {
    return queryRows(
      `SELECT s.id, s.student_code AS "studentCode", s.full_name AS "fullName", s.roll_number AS "rollNumber"
       FROM edu.students s
       WHERE s.institute_id = $1 AND s.deleted_at IS NULL AND s.status = 'ACTIVE'
         AND (($2::uuid IS NOT NULL AND s.section_id = $2) OR ($3::uuid IS NOT NULL AND ${inBatchSql('s', '$3')}))
         AND ($4::uuid[] IS NULL OR s.id = ANY($4::uuid[]))
       ORDER BY s.roll_number NULLS LAST, s.full_name`,
      [instituteId, sectionId, batchId, studentIds],
    );
  }

  // Parents ----------------------------------------------------------------

  async upsertParent(instituteId, { fullName, phone = null, email = null }) {
    if (phone) {
      return queryOne(
        `INSERT INTO edu.parents (institute_id, full_name, phone, email)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (institute_id, phone) WHERE phone IS NOT NULL
         DO UPDATE SET full_name = EXCLUDED.full_name, email = COALESCE(EXCLUDED.email, edu.parents.email), updated_at = now()
         RETURNING id`,
        [instituteId, fullName, phone, email],
      );
    }
    return queryOne(`INSERT INTO edu.parents (institute_id, full_name, email) VALUES ($1, $2, $3) RETURNING id`, [
      instituteId,
      fullName,
      email,
    ]);
  }

  async linkParent(instituteId, studentId, parentId, { relation, isPrimary }) {
    await queryOne(
      `INSERT INTO edu.student_parents (institute_id, student_id, parent_id, relation, is_primary)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING RETURNING parent_id`,
      [instituteId, studentId, parentId, relation, isPrimary],
    );
  }

  async listParents(instituteId, studentId) {
    return queryRows(
      `SELECT p.id, p.full_name AS "fullName", p.phone, p.email, sp.relation, sp.is_primary AS "isPrimary"
       FROM edu.student_parents sp
       JOIN edu.parents p ON p.institute_id = sp.institute_id AND p.id = sp.parent_id
       WHERE sp.institute_id = $1 AND sp.student_id = $2
       ORDER BY sp.is_primary DESC, p.full_name`,
      [instituteId, studentId],
    );
  }

  /** Active students the caller may see (teachers: allocated sections/batches only). */
  async countVisible(instituteId, scope) {
    const row = await queryOne(
      `SELECT COUNT(*)::int AS n FROM edu.students s
       WHERE s.institute_id = $1 AND s.status = 'ACTIVE' AND s.deleted_at IS NULL
         AND ($2::boolean OR s.section_id = ANY($3::uuid[]) OR ${inAnyBatchSql('s', '$4::uuid[]')})`,
      [instituteId, scope.full, scope.sectionIds, scope.batchIds],
    );
    return row.n;
  }

  /** What giving a student a sign-in needs: contact, branch and whether one is linked already. */
  findAccountTarget(instituteId, studentId) {
    return queryOne(
      `SELECT id, full_name AS "fullName", email, user_id AS "userId", branch_id AS "branchId", status
         FROM edu.students WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [instituteId, studentId],
    );
  }

  linkUser(instituteId, studentId, userId) {
    return queryOne(
      `UPDATE edu.students SET user_id = $3, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND user_id IS NULL AND deleted_at IS NULL RETURNING id`,
      [instituteId, studentId, userId],
    );
  }
}

export const studentRepository = new StudentRepository();
