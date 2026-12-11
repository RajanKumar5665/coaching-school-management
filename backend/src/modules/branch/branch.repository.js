import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

export const branchMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'code',
    'name',
    'branch_type',
    'status',
    'is_default',
    'address',
    'phone',
    'email',
    'version',
    'created_at',
    'updated_at',
  ],
});

const toBranch = (row) => branchMapper.toEntity(row);

const UPDATABLE = Object.freeze({
  name: 'name',
  status: 'status',
  address: 'address',
  phone: 'phone',
  email: 'email',
});

// Runs in the tenant store (main for SHARED, the institute's own database for DEDICATED). The branches table
// itself is not branch-scoped; who may see which branch is decided by the service from member_branch_access.
class BranchRepository {
  async list(instituteId) {
    const rows = await queryRows(
      `SELECT * FROM edu.branches WHERE institute_id = $1 ORDER BY is_default DESC, lower(name)`,
      [instituteId],
    );
    return rows.map(toBranch);
  }

  async findById(instituteId, branchId) {
    return toBranch(
      await queryOne(`SELECT * FROM edu.branches WHERE institute_id = $1 AND id = $2`, [instituteId, branchId]),
    );
  }

  async create(instituteId, { code, name, branchType, address = null, phone = null, email = null, isDefault = false }) {
    return toBranch(
      await queryOne(
        `INSERT INTO edu.branches (institute_id, code, name, branch_type, address, phone, email, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [instituteId, code, name, branchType, address, phone, email, isDefault],
      ),
    );
  }

  /** Idempotent default branch for a new institute (provisioning, both database modes). */
  async ensureDefault(instituteId, { branchType, address = null, phone = null, email = null }) {
    await queryOne(
      `INSERT INTO edu.branches (institute_id, code, name, branch_type, is_default, address, phone, email)
       SELECT $1, 'MAIN', 'Main branch', $2, true, left($3, 500),
              CASE WHEN $4 ~ '^[0-9+][0-9 -]{6,19}$' THEN $4 END, left($5, 254)
        WHERE NOT EXISTS (SELECT 1 FROM edu.branches WHERE institute_id = $1 AND is_default)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [instituteId, branchType, address, phone, email],
    );
    return queryOne(`SELECT id FROM edu.branches WHERE institute_id = $1 AND is_default`, [instituteId]);
  }

  async update(instituteId, branchId, changes, version) {
    const sets = [];
    const params = [instituteId, branchId, version];
    for (const [key, column] of Object.entries(UPDATABLE)) {
      if (changes[key] !== undefined) {
        params.push(changes[key]);
        sets.push(`${column} = $${params.length}`);
      }
    }
    if (sets.length === 0) return this.findById(instituteId, branchId);
    return toBranch(
      await queryOne(
        `UPDATE edu.branches SET ${sets.join(', ')}, version = version + 1
          WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING *`,
        params,
      ),
    );
  }

  // Access ---------------------------------------------------------------------------------------

  async listAccessForMember(instituteId, memberId) {
    const rows = await queryRows(
      `SELECT branch_id FROM edu.member_branch_access WHERE institute_id = $1 AND member_id = $2`,
      [instituteId, memberId],
    );
    return rows.map((r) => r.branch_id);
  }

  async listAccess(instituteId) {
    const rows = await queryRows(`SELECT member_id, branch_id FROM edu.member_branch_access WHERE institute_id = $1`, [
      instituteId,
    ]);
    const byMember = new Map();
    for (const row of rows) {
      if (!byMember.has(row.member_id)) byMember.set(row.member_id, []);
      byMember.get(row.member_id).push(row.branch_id);
    }
    return byMember;
  }

  async grantAccess(instituteId, memberId, branchIds, grantedBy) {
    if (branchIds.length === 0) return;
    await queryRows(
      `INSERT INTO edu.member_branch_access (institute_id, member_id, branch_id, granted_by)
       SELECT $1, $2, b, $4 FROM unnest($3::uuid[]) AS b
       ON CONFLICT DO NOTHING`,
      [instituteId, memberId, branchIds, grantedBy],
    );
  }

  async revokeAccess(instituteId, memberId, branchIds) {
    if (branchIds.length === 0) return;
    await queryRows(
      `DELETE FROM edu.member_branch_access WHERE institute_id = $1 AND member_id = $2 AND branch_id = ANY($3::uuid[])`,
      [instituteId, memberId, branchIds],
    );
  }
}

export const branchRepository = new BranchRepository();
