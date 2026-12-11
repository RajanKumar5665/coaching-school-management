import { BaseRepository } from '../../database/base-repository.js';
import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

export const userMapper = createMapper({
  columns: [
    'id',
    'email',
    'phone',
    'password_hash',
    'google_id',
    'full_name',
    'avatar_url',
    'is_active',
    'last_login_at',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  hidden: ['passwordHash'],
});

class UserRepository extends BaseRepository {
  constructor() {
    super({
      table: 'edu.users',
      mapper: userMapper,
      tenantScoped: false,
      softDelete: true,
      versioned: true,
    });
  }

  async findForAuthByEmail(email) {
    const row = await queryOne(`SELECT * FROM edu.users WHERE email = $1 AND deleted_at IS NULL LIMIT 1`, [email]);
    return this.mapper.toEntity(row, { includeHidden: true });
  }

  async findForAuthByPhone(phone) {
    const row = await queryOne(`SELECT * FROM edu.users WHERE phone = $1 AND deleted_at IS NULL LIMIT 1`, [phone]);
    return this.mapper.toEntity(row, { includeHidden: true });
  }

  async findByEmailOrPhone({ email = null, phone = null }) {
    const row = await queryOne(
      `SELECT *, password_hash IS NOT NULL AS has_password FROM edu.users
       WHERE deleted_at IS NULL
         AND (($1::citext IS NOT NULL AND email = $1) OR ($2::text IS NOT NULL AND phone = $2))
       LIMIT 1`,
      [email, phone],
    );
    return this.mapper.toEntity(row);
  }

  async setPasswordHash(userId, passwordHash) {
    return queryOne(
      `UPDATE edu.users SET password_hash = $2, version = version + 1, updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
      [userId, passwordHash],
    );
  }

  async createUser({ email = null, phone = null, passwordHash = null, googleId = null, fullName }) {
    const row = await queryOne(
      `INSERT INTO edu.users (email, phone, password_hash, google_id, full_name)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [email, phone, passwordHash, googleId, fullName],
    );
    return this.mapper.toEntity(row);
  }

  async touchLastLogin(userId) {
    await queryOne(`UPDATE edu.users SET last_login_at = now(), updated_at = now() WHERE id = $1`, [userId]);
  }

  async listMembershipsForUser(userId) {
    return queryRows(
      `SELECT
         m.id AS member_id,
         m.institute_id,
         m.status AS member_status,
         m.custom_permissions,
         i.code AS institute_code,
         i.name AS institute_name,
         i.slug AS institute_slug,
         i.type AS institute_type,
         i.status AS institute_status,
         r.code AS role_code,
         r.name AS role_name
       FROM edu.institute_members m
       JOIN edu.institutes i ON i.id = m.institute_id AND i.deleted_at IS NULL
       JOIN edu.roles r ON r.id = m.role_id
       WHERE m.user_id = $1 AND m.deleted_at IS NULL
       ORDER BY i.name ASC`,
      [userId],
    );
  }
  async addMembership({ instituteId, userId, roleCode, customPermissions = [] }) {
    return queryOne(
      `INSERT INTO edu.institute_members (institute_id, user_id, role_id, status, custom_permissions)
       SELECT $1, $2, r.id, 'ACTIVE', $4::jsonb FROM edu.roles r WHERE r.code = $3
       RETURNING id, institute_id, user_id, role_id, status, custom_permissions`,
      [instituteId, userId, roleCode, JSON.stringify(customPermissions)],
    );
  }

  async setMemberCustomPermissions(instituteId, memberId, permissions) {
    return queryOne(
      `UPDATE edu.institute_members
       SET custom_permissions = $3::jsonb, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL
       RETURNING id, custom_permissions, version`,
      [instituteId, memberId, JSON.stringify(permissions)],
    );
  }

  // Tenant-store mirrors (same UUIDs as the central rows; never a password or session).
  async upsertLocalUser({ id, email, phone, fullName }) {
    return queryOne(
      `INSERT INTO edu.users (id, email, phone, full_name) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, phone = EXCLUDED.phone, full_name = EXCLUDED.full_name
       RETURNING id`,
      [id, email ?? null, phone ?? null, fullName],
    );
  }

  async upsertLocalMember({ id, instituteId, userId, roleId, status, customPermissions }) {
    return queryOne(
      `INSERT INTO edu.institute_members (id, institute_id, user_id, role_id, status, custom_permissions)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, custom_permissions = EXCLUDED.custom_permissions, role_id = EXCLUDED.role_id,
             updated_at = now()
       RETURNING id`,
      [id, instituteId, userId, roleId, status, JSON.stringify(customPermissions ?? [])],
    );
  }

  async softDeleteMember(instituteId, memberId) {
    return queryOne(
      `UPDATE edu.institute_members SET status = 'INACTIVE', deleted_at = now(), version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
      [instituteId, memberId],
    );
  }

  async findMember(instituteId, memberId) {
    return queryOne(
      `SELECT id, institute_id, user_id, role_id, status, custom_permissions FROM edu.institute_members
       WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [instituteId, memberId],
    );
  }

  // Staff directory (central) -------------------------------------------------------------------

  async listMembersByRoles(instituteId, roleCodes) {
    return queryRows(
      `SELECT m.id AS member_id, m.user_id, m.status, m.custom_permissions,
              u.full_name, u.email, u.phone, u.password_hash IS NOT NULL AS activated,
              r.code AS role_code, r.name AS role_name
         FROM edu.institute_members m
         JOIN edu.users u ON u.id = m.user_id
         JOIN edu.roles r ON r.id = m.role_id
        WHERE m.institute_id = $1 AND m.deleted_at IS NULL AND r.code = ANY($2::text[])
        ORDER BY lower(u.full_name)`,
      [instituteId, roleCodes],
    );
  }

  async findMemberWithRole(instituteId, memberId) {
    return queryOne(
      `SELECT m.id AS member_id, m.user_id, m.role_id, m.status, m.custom_permissions,
              u.full_name, u.email, u.phone, u.password_hash IS NOT NULL AS activated,
              r.code AS role_code, r.name AS role_name
         FROM edu.institute_members m
         JOIN edu.users u ON u.id = m.user_id
         JOIN edu.roles r ON r.id = m.role_id
        WHERE m.institute_id = $1 AND m.id = $2 AND m.deleted_at IS NULL`,
      [instituteId, memberId],
    );
  }

  /** Active members who hold a permission, through their role or as a custom grant (e.g. counsellors). */
  async listMembersWithPermission(instituteId, permission) {
    return queryRows(
      `SELECT m.id AS "memberId", u.full_name AS "fullName", r.name AS "roleName"
         FROM edu.institute_members m
         JOIN edu.users u ON u.id = m.user_id
         JOIN edu.roles r ON r.id = m.role_id
        WHERE m.institute_id = $1 AND m.deleted_at IS NULL AND m.status = 'ACTIVE'
          AND (m.custom_permissions ? $2
               OR EXISTS (SELECT 1 FROM edu.role_permissions rp JOIN edu.permissions p ON p.id = rp.permission_id
                           WHERE rp.role_id = r.id AND p.code = $2))
        ORDER BY lower(u.full_name)`,
      [instituteId, permission],
    );
  }

  /** Central catalogue row plus its default permissions. */
  async findRoleWithPermissions(roleCode) {
    return queryOne(
      `SELECT r.id, r.code, r.name, r.scope, r.description,
              COALESCE(array_agg(p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
         FROM edu.roles r
         LEFT JOIN edu.role_permissions rp ON rp.role_id = r.id
         LEFT JOIN edu.permissions p ON p.id = rp.permission_id
        WHERE r.code = $1
        GROUP BY r.id`,
      [roleCode],
    );
  }

  async setMemberStatus(instituteId, memberId, status) {
    return queryOne(
      `UPDATE edu.institute_members SET status = $3, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL
       RETURNING id, status`,
      [instituteId, memberId, status],
    );
  }
}

export const userRepository = new UserRepository();
