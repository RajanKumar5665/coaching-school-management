import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { INSTITUTE_SORTABLE } from './institute.constants.js';

export const instituteMapper = createMapper({
  columns: [
    'id',
    'code',
    'name',
    'slug',
    'type',
    'status',
    'email',
    'phone',
    'address',
    'description',
    'logo_url',
    'registration_qr_version',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
});

class InstituteRepository {
  async createInstitute({
    name,
    slug,
    type,
    email = null,
    phone = null,
    address = null,
    description = null,
    logoUrl = null,
    status = 'ACTIVE',
  }) {
    const row = await queryOne(
      `INSERT INTO edu.institutes (code, name, slug, type, status, email, phone, address, description, logo_url)
       VALUES ('', $1, $2, $3, $9, $4, $5, $6, $7, $8)
       RETURNING *`,
      [name, slug, type, email, phone, address, description, logoUrl, status],
    );
    return instituteMapper.toEntity(row);
  }

  async findById(id) {
    const row = await queryOne(`SELECT * FROM edu.institutes WHERE id = $1 AND deleted_at IS NULL LIMIT 1`, [id]);
    return instituteMapper.toEntity(row);
  }

  async findRoleByCode(roleCode) {
    return queryOne(`SELECT id, code, name FROM edu.roles WHERE code = $1 LIMIT 1`, [roleCode]);
  }

  async createMembership({ instituteId, userId, roleId }) {
    return queryOne(
      `INSERT INTO edu.institute_members (institute_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'ACTIVE')
       RETURNING id, institute_id, user_id, role_id, status, joined_at`,
      [instituteId, userId, roleId],
    );
  }

  async findProvisioningJobByKey(idempotencyKey) {
    return queryOne(`SELECT institute_id, status FROM edu.provisioning_jobs WHERE idempotency_key = $1`, [
      idempotencyKey,
    ]);
  }

  // Staged (dedicated) provisioning -----------------------------------------------------

  async createProvisioningJob({ instituteId, idempotencyKey, operatorId, tenantDefaults }) {
    return queryOne(
      `INSERT INTO edu.provisioning_jobs
         (institute_id, idempotency_key, status, current_step, created_by_operator_id, tenant_defaults)
       VALUES ($1, $2, 'PROVISIONING', 'RESERVED', $3, $4::jsonb)
       RETURNING id, status, current_step`,
      [instituteId, idempotencyKey, operatorId, JSON.stringify(tenantDefaults)],
    );
  }

  async lockProvisioningJob(instituteId) {
    return queryOne(
      `SELECT id, status, current_step, attempts, updated_at FROM edu.provisioning_jobs WHERE institute_id = $1 FOR UPDATE`,
      [instituteId],
    );
  }

  async markProvisioningFailed(instituteId, { step, errorCode }) {
    await queryOne(
      `UPDATE edu.provisioning_jobs
       SET status = 'PROVISIONING_FAILED', current_step = $2, last_error_code = $3, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND status <> 'ACTIVE' RETURNING id`,
      [instituteId, step, errorCode],
    );
    await queryOne(
      `UPDATE edu.institutes SET status = 'PROVISIONING_FAILED', version = version + 1, updated_at = now()
       WHERE id = $1 AND status IN ('PROVISIONING', 'PROVISIONING_FAILED') RETURNING id`,
      [instituteId],
    );
  }

  async markProvisioningRetry(instituteId) {
    return queryOne(
      `UPDATE edu.provisioning_jobs
       SET status = 'PROVISIONING', attempts = attempts + 1, last_error_code = NULL, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND status <> 'ACTIVE' RETURNING id, attempts`,
      [instituteId],
    );
  }

  /** Compare-and-set: only one finaliser wins, so the invitation is queued exactly once. */
  async completeProvisioning(instituteId) {
    const job = await queryOne(
      `UPDATE edu.provisioning_jobs
       SET status = 'ACTIVE', current_step = 'COMPLETED', completed_at = now(), last_error_code = NULL,
           version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND status <> 'ACTIVE' RETURNING id`,
      [instituteId],
    );
    if (!job) return null;
    return queryOne(
      `UPDATE edu.institutes SET status = 'ACTIVE', version = version + 1, updated_at = now()
       WHERE id = $1 AND status IN ('PROVISIONING', 'PROVISIONING_FAILED') RETURNING *`,
      [instituteId],
    );
  }

  async listStaleProvisioningJobs(olderThanSeconds) {
    return queryRows(
      `SELECT institute_id FROM edu.provisioning_jobs
       WHERE status = 'PROVISIONING' AND updated_at < now() - make_interval(secs => $1)
       ORDER BY updated_at LIMIT 50`,
      [olderThanSeconds],
    );
  }

  async findProvisioningJob(instituteId) {
    return queryOne(
      `SELECT status, current_step AS "currentStep", attempts, last_error_code AS "lastErrorCode",
              updated_at AS "updatedAt", completed_at AS "completedAt"
       FROM edu.provisioning_jobs WHERE institute_id = $1`,
      [instituteId],
    );
  }

  /** Everything the dedicated database needs for its local identity anchor (no passwords). */
  async loadTenantSeed(instituteId) {
    const institute = await this.findById(instituteId);
    const roles = await queryRows(`SELECT id, code, name, scope, description FROM edu.roles ORDER BY code`);
    const members = await queryRows(
      `SELECT m.id AS member_id, m.user_id, m.role_id, m.status, m.custom_permissions, u.email, u.phone, u.full_name
       FROM edu.institute_members m JOIN edu.users u ON u.id = m.user_id
       WHERE m.institute_id = $1 AND m.deleted_at IS NULL`,
      [instituteId],
    );
    const job = await queryOne(`SELECT tenant_defaults FROM edu.provisioning_jobs WHERE institute_id = $1`, [
      instituteId,
    ]);
    return { institute, roles, members, defaults: job?.tenant_defaults ?? {} };
  }

  /** Tenant-local profile, read from the routed store (main or dedicated). */
  async findTenantProfile(instituteId) {
    return queryOne(
      `SELECT i.id, i.code, i.name, i.slug, i.type, i.status, i.email, i.phone, i.address, i.logo_url AS "logoUrl",
              s.timezone, s.currency, s.academic_year_start_month AS "academicYearStartMonth",
              w.template_key AS "websiteTemplate", w.is_published AS "websitePublished"
       FROM edu.institutes i
       LEFT JOIN edu.institute_settings s ON s.institute_id = i.id
       LEFT JOIN edu.website_configurations w ON w.institute_id = i.id
       WHERE i.id = $1 AND i.deleted_at IS NULL`,
      [instituteId],
    );
  }

  async recordSharedProvisioning({ instituteId, idempotencyKey, operatorId }) {
    await queryOne(
      `INSERT INTO edu.institute_database_configs (institute_id, mode, status, last_verified_at)
       VALUES ($1, 'SHARED', 'ACTIVE', now()) RETURNING id`,
      [instituteId],
    );
    return queryOne(
      `INSERT INTO edu.provisioning_jobs
         (institute_id, idempotency_key, status, current_step, created_by_operator_id, completed_at)
       VALUES ($1, $2, 'ACTIVE', 'COMPLETED', $3, now())
       RETURNING id, status`,
      [instituteId, idempotencyKey, operatorId],
    );
  }

  async initializeDefaults({
    instituteId,
    instituteName,
    instituteType,
    templateKey,
    contactEmail,
    contactPhone,
    address,
  }) {
    // The institute's first (default) branch; later branches are added from the portal or the vendor console.
    await queryOne(
      `INSERT INTO edu.branches (institute_id, code, name, branch_type, is_default, address, phone, email)
       SELECT $1, 'MAIN', 'Main branch', $2, true, left($3, 500),
              CASE WHEN $4 ~ '^[0-9+][0-9 -]{6,19}$' THEN $4 END, left($5, 254)
        WHERE NOT EXISTS (SELECT 1 FROM edu.branches WHERE institute_id = $1 AND is_default)
       RETURNING id`,
      [instituteId, instituteType, address ?? null, contactPhone ?? null, contactEmail ?? null],
    );
    await queryOne(`INSERT INTO edu.institute_settings (institute_id) VALUES ($1) RETURNING id`, [instituteId]);
    await queryOne(`INSERT INTO edu.institute_attendance_settings (institute_id) VALUES ($1) RETURNING id`, [
      instituteId,
    ]);
    await queryOne(
      `INSERT INTO edu.website_configurations (institute_id, template_key, hero_title, contact_info)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id`,
      [instituteId, templateKey, instituteName, JSON.stringify({ email: contactEmail, phone: contactPhone, address })],
    );
  }

  async paginate({ page, limit, sortBy, sortOrder, status, type, search }) {
    const pg = normalizePagination({ page, limit });
    const conditions = ['i.deleted_at IS NULL'];
    const params = [];
    let idx = 1;

    if (status) {
      conditions.push(`i.status = $${idx}`);
      params.push(status);
      idx += 1;
    }
    if (type) {
      conditions.push(`i.type = $${idx}`);
      params.push(type);
      idx += 1;
    }
    if (search) {
      conditions.push(`(i.name ILIKE $${idx} OR i.code ILIKE $${idx} OR i.slug::text ILIKE $${idx})`);
      params.push(`%${search}%`);
      idx += 1;
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const order = buildOrderBy(sortBy, sortOrder, INSTITUTE_SORTABLE, 'createdAt');
    params.push(pg.limit, pg.offset);

    const rows = await queryRows(
      `SELECT
         i.*,
         (SELECT d.domain FROM edu.institute_domains d WHERE d.institute_id = i.id AND d.is_primary = true LIMIT 1) AS primary_domain,
         (SELECT p.name FROM edu.subscriptions s JOIN edu.subscription_plans p ON p.id = s.plan_id WHERE s.institute_id = i.id ORDER BY s.created_at DESC LIMIT 1) AS plan_name,
         (SELECT s.status FROM edu.subscriptions s WHERE s.institute_id = i.id ORDER BY s.created_at DESC LIMIT 1) AS subscription_status,
         COUNT(*) OVER() AS _total_count
       FROM edu.institutes i
       ${where}
       ${order}
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params,
    );

    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => ({
        ...instituteMapper.toEntity(r),
        primaryDomain: r.primary_domain,
        planName: r.plan_name,
        subscriptionStatus: r.subscription_status,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async getDetailRelations(instituteId) {
    const [owners, domains, subscription, memberCounts] = await Promise.all([
      queryRows(
        `SELECT u.id, u.full_name, u.email, u.phone, m.status AS member_status
         FROM edu.institute_members m
         JOIN edu.roles r ON r.id = m.role_id AND r.code = 'INSTITUTE_OWNER'
         JOIN edu.users u ON u.id = m.user_id AND u.deleted_at IS NULL
         WHERE m.institute_id = $1 AND m.deleted_at IS NULL`,
        [instituteId],
      ),
      queryRows(
        `SELECT * FROM edu.institute_domains WHERE institute_id = $1 ORDER BY is_primary DESC, created_at ASC`,
        [instituteId],
      ),
      queryOne(
        `SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.monthly_price_paise, p.student_limit, p.teacher_limit, p.custom_domain_allowed
         FROM edu.subscriptions s
         JOIN edu.subscription_plans p ON p.id = s.plan_id
         WHERE s.institute_id = $1
         ORDER BY s.created_at DESC
         LIMIT 1`,
        [instituteId],
      ),
      queryRows(
        `SELECT r.code AS role_code, COUNT(*)::int AS count
         FROM edu.institute_members m
         JOIN edu.roles r ON r.id = m.role_id
         WHERE m.institute_id = $1 AND m.deleted_at IS NULL
         GROUP BY r.code`,
        [instituteId],
      ),
    ]);

    return { owners, domains, subscription, memberCounts };
  }

  async updateInstitute(id, payload, expectedVersion) {
    const sets = ['version = version + 1', 'updated_at = now()'];
    const params = [];
    let idx = 1;

    for (const [key, val] of Object.entries(payload)) {
      if (val === undefined) {
        continue;
      }
      const col = instituteMapper.toColumn(key);
      if (!col || col === 'id' || col === 'code' || col === 'slug') {
        continue;
      }
      sets.push(`${col} = $${idx}`);
      params.push(val);
      idx += 1;
    }

    params.push(id, expectedVersion);
    const row = await queryOne(
      `UPDATE edu.institutes
       SET ${sets.join(', ')}
       WHERE id = $${idx} AND version = $${idx + 1} AND deleted_at IS NULL
       RETURNING *`,
      params,
    );
    return instituteMapper.toEntity(row);
  }

  async setStatus(id, status, expectedVersion) {
    const row = await queryOne(
      `UPDATE edu.institutes
       SET status = $1, version = version + 1, updated_at = now()
       WHERE id = $2 AND version = $3 AND deleted_at IS NULL
       RETURNING *`,
      [status, id, expectedVersion],
    );
    return instituteMapper.toEntity(row);
  }

  async incrementQrVersion(id) {
    const row = await queryOne(
      `UPDATE edu.institutes
       SET registration_qr_version = registration_qr_version + 1, version = version + 1, updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING *`,
      [id],
    );
    return instituteMapper.toEntity(row);
  }
}

export const instituteRepository = new InstituteRepository();
