import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

export const admissionMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'full_name',
    'gender',
    'date_of_birth',
    'email',
    'phone',
    'guardian_name',
    'guardian_phone',
    'address',
    'standard_id',
    'course_id',
    'batch_id',
    'source',
    'requested_by_user',
    'status',
    'decision_note',
    'decided_by',
    'decided_at',
    'student_id',
    'version',
    'created_at',
    'updated_at',
  ],
});

const COLUMNS = {
  fullName: 'full_name',
  gender: 'gender',
  dateOfBirth: 'date_of_birth',
  email: 'email',
  phone: 'phone',
  guardianName: 'guardian_name',
  guardianPhone: 'guardian_phone',
  address: 'address',
  standardId: 'standard_id',
  courseId: 'course_id',
  batchId: 'batch_id',
  source: 'source',
  requestedByUser: 'requested_by_user',
};

class AdmissionRepository {
  async create(instituteId, payload) {
    const cols = ['institute_id'];
    const params = [instituteId];
    for (const [key, col] of Object.entries(COLUMNS)) {
      if (payload[key] !== undefined) {
        cols.push(col);
        params.push(payload[key]);
      }
    }
    const row = await queryOne(
      `INSERT INTO edu.admission_requests (${cols.join(', ')})
       VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      params,
    );
    return admissionMapper.toEntity(row);
  }

  async lockById(instituteId, id) {
    const row = await queryOne(`SELECT * FROM edu.admission_requests WHERE institute_id = $1 AND id = $2 FOR UPDATE`, [
      instituteId,
      id,
    ]);
    return admissionMapper.toEntity(row);
  }

  async paginate(instituteId, { page, limit, status }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT *, COUNT(*) OVER() AS _total_count
       FROM edu.admission_requests
       WHERE institute_id = $1 AND ($2::edu.request_status IS NULL OR status = $2)
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4`,
      [instituteId, status ?? null, pg.limit, pg.offset],
    );
    return {
      items: rows.map((r) => admissionMapper.toEntity(r)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  // Compare-and-set on PENDING + version.
  async decide(instituteId, id, { status, note, decidedBy, studentId = null, version }) {
    const row = await queryOne(
      `UPDATE edu.admission_requests
       SET status = $3, decision_note = $4, decided_by = $5, decided_at = now(), student_id = $6,
           version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND status = 'PENDING' AND version = $7
       RETURNING *`,
      [instituteId, id, status, note ?? null, decidedBy, studentId, version],
    );
    return admissionMapper.toEntity(row);
  }

  async countPending(instituteId) {
    const row = await queryOne(
      `SELECT COUNT(*)::int AS n FROM edu.admission_requests WHERE institute_id = $1 AND status = 'PENDING'`,
      [instituteId],
    );
    return row.n;
  }
}

export const admissionRepository = new AdmissionRepository();
