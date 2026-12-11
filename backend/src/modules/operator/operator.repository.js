import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { AUDIT_SORTABLE, TICKET_SORTABLE } from './operator.constants.js';

const ticketMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'created_by_user_id',
    'subject',
    'description',
    'priority',
    'status',
    'assigned_operator_id',
    'resolution_note',
    'resolved_at',
    'version',
    'created_at',
    'updated_at',
  ],
});

const announcementMapper = createMapper({
  columns: [
    'id',
    'title',
    'body',
    'target_scope',
    'is_published',
    'published_at',
    'created_by_operator_id',
    'version',
    'created_at',
    'updated_at',
  ],
});

class OperatorRepository {
  async getOverviewMetrics() {
    const [
      instituteStats,
      memberStats,
      revenueStats,
      mrrStats,
      expiringSubscriptions,
      recentRegistrations,
      recentActivities,
    ] = await Promise.all([
      queryOne(`
          SELECT
            COUNT(*)::int AS total_institutes,
            COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active_institutes,
            COUNT(*) FILTER (WHERE status = 'SUSPENDED')::int AS suspended_institutes
          FROM edu.institutes
          WHERE deleted_at IS NULL
        `),
      queryOne(`
          SELECT
            COUNT(*) FILTER (WHERE r.code = 'STUDENT')::int AS total_students,
            COUNT(*) FILTER (WHERE r.code = 'TEACHER')::int AS total_teachers
          FROM edu.institute_members m
          JOIN edu.roles r ON r.id = m.role_id
          WHERE m.deleted_at IS NULL AND m.status = 'ACTIVE'
        `),
      queryOne(`
          SELECT COALESCE(SUM(amount_paise), 0)::bigint AS subscription_revenue_paise
          FROM edu.platform_payments
          WHERE status = 'CAPTURED'
        `),
      queryOne(`
          SELECT COALESCE(SUM(p.monthly_price_paise), 0)::bigint AS mrr_paise
          FROM edu.subscriptions s
          JOIN edu.subscription_plans p ON p.id = s.plan_id
          JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL
          WHERE s.status = 'ACTIVE' AND i.status = 'ACTIVE'
        `),
      queryRows(`
          SELECT
            s.id,
            s.institute_id,
            i.code AS institute_code,
            i.name AS institute_name,
            p.name AS plan_name,
            s.status,
            s.ends_at
          FROM edu.subscriptions s
          JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL
          JOIN edu.subscription_plans p ON p.id = s.plan_id
          WHERE s.status IN ('ACTIVE', 'TRIAL', 'GRACE_PERIOD')
            AND s.ends_at <= now() + INTERVAL '14 days'
          ORDER BY s.ends_at ASC
          LIMIT 10
        `),
      queryRows(`
          SELECT id, code, name, slug, type, status, created_at
          FROM edu.institutes
          WHERE deleted_at IS NULL
          ORDER BY created_at DESC
          LIMIT 10
        `),
      queryRows(`
          SELECT id, institute_id, actor, action, resource_type, resource_id, created_at
          FROM edu.audit_logs
          ORDER BY created_at DESC
          LIMIT 15
        `),
    ]);

    return {
      totalInstitutes: instituteStats?.total_institutes ?? 0,
      activeInstitutes: instituteStats?.active_institutes ?? 0,
      suspendedInstitutes: instituteStats?.suspended_institutes ?? 0,
      totalStudents: memberStats?.total_students ?? 0,
      totalTeachers: memberStats?.total_teachers ?? 0,
      subscriptionRevenuePaise: revenueStats?.subscription_revenue_paise ?? 0,
      mrrPaise: mrrStats?.mrr_paise ?? 0,
      expiringSubscriptions,
      recentRegistrations,
      recentActivities,
    };
  }

  async paginateSupportTickets({ page, limit, sortBy, sortOrder, status, priority }) {
    const pg = normalizePagination({ page, limit });
    const conditions = [];
    const params = [];
    let idx = 1;

    if (status) {
      conditions.push(`t.status = $${idx}`);
      params.push(status);
      idx += 1;
    }
    if (priority) {
      conditions.push(`t.priority = $${idx}`);
      params.push(priority);
      idx += 1;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const order = buildOrderBy(sortBy, sortOrder, TICKET_SORTABLE, 'createdAt');
    params.push(pg.limit, pg.offset);

    const rows = await queryRows(
      `SELECT
         t.*,
         i.name AS institute_name,
         i.code AS institute_code,
         COUNT(*) OVER() AS _total_count
       FROM edu.support_tickets t
       LEFT JOIN edu.institutes i ON i.id = t.institute_id
       ${where}
       ${order}
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params,
    );

    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => ({
        ...ticketMapper.toEntity(r),
        instituteName: r.institute_name,
        instituteCode: r.institute_code,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async updateSupportTicket(ticketId, { status, assignedOperatorId, resolutionNote }, expectedVersion) {
    const sets = ['version = version + 1', 'updated_at = now()'];
    const params = [];
    let idx = 1;

    if (status !== undefined) {
      sets.push(`status = $${idx}`);
      params.push(status);
      idx += 1;
      if (status === 'RESOLVED' || status === 'CLOSED') {
        sets.push('resolved_at = now()');
      }
    }
    if (assignedOperatorId !== undefined) {
      sets.push(`assigned_operator_id = $${idx}`);
      params.push(assignedOperatorId);
      idx += 1;
    }
    if (resolutionNote !== undefined) {
      sets.push(`resolution_note = $${idx}`);
      params.push(resolutionNote);
      idx += 1;
    }

    params.push(ticketId, expectedVersion);
    const row = await queryOne(
      `UPDATE edu.support_tickets SET ${sets.join(', ')}
       WHERE id = $${idx} AND version = $${idx + 1}
       RETURNING *`,
      params,
    );
    return ticketMapper.toEntity(row);
  }

  async listAnnouncements({ page, limit }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT *, COUNT(*) OVER() AS _total_count
       FROM edu.platform_announcements
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [pg.limit, pg.offset],
    );
    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => announcementMapper.toEntity(r)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async createAnnouncement({ title, body, targetScope, isPublished, operatorId }) {
    const row = await queryOne(
      `INSERT INTO edu.platform_announcements (
         title, body, target_scope, is_published, published_at, created_by_operator_id
       )
       VALUES ($1, $2, $3, $4, CASE WHEN $4 THEN now() ELSE NULL END, $5)
       RETURNING *`,
      [title, body, targetScope, isPublished, operatorId],
    );
    return announcementMapper.toEntity(row);
  }

  async updateAnnouncement(id, { title, body, targetScope, isPublished }, expectedVersion) {
    const sets = ['version = version + 1', 'updated_at = now()'];
    const params = [];
    let idx = 1;

    if (title !== undefined) {
      sets.push(`title = $${idx}`);
      params.push(title);
      idx += 1;
    }
    if (body !== undefined) {
      sets.push(`body = $${idx}`);
      params.push(body);
      idx += 1;
    }
    if (targetScope !== undefined) {
      sets.push(`target_scope = $${idx}`);
      params.push(targetScope);
      idx += 1;
    }
    if (isPublished !== undefined) {
      sets.push(`is_published = $${idx}`);
      params.push(isPublished);
      idx += 1;
      if (isPublished) {
        sets.push('published_at = COALESCE(published_at, now())');
      }
    }

    params.push(id, expectedVersion);
    const row = await queryOne(
      `UPDATE edu.platform_announcements SET ${sets.join(', ')}
       WHERE id = $${idx} AND version = $${idx + 1}
       RETURNING *`,
      params,
    );
    return announcementMapper.toEntity(row);
  }

  async listPlatformSettings() {
    return queryRows(
      `SELECT key, value, updated_by_operator_id, updated_at FROM edu.platform_settings ORDER BY key ASC`,
    );
  }

  async upsertPlatformSetting({ key, value, operatorId }) {
    return queryOne(
      `INSERT INTO edu.platform_settings (key, value, updated_by_operator_id, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (key) DO UPDATE SET
         value = EXCLUDED.value,
         updated_by_operator_id = EXCLUDED.updated_by_operator_id,
         updated_at = now()
       RETURNING key, value, updated_by_operator_id, updated_at`,
      [key, JSON.stringify(value), operatorId],
    );
  }

  async paginateAuditLogs({ page, limit, sortBy, sortOrder, instituteId, action }) {
    const pg = normalizePagination({ page, limit });
    const conditions = [];
    const params = [];
    let idx = 1;

    if (instituteId) {
      conditions.push(`a.institute_id = $${idx}`);
      params.push(instituteId);
      idx += 1;
    }
    if (action) {
      conditions.push(`a.action = $${idx}`);
      params.push(action);
      idx += 1;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const order = buildOrderBy(sortBy, sortOrder, AUDIT_SORTABLE, 'createdAt');
    params.push(pg.limit, pg.offset);

    const rows = await queryRows(
      `SELECT a.*, i.name AS institute_name, COUNT(*) OVER() AS _total_count
       FROM edu.audit_logs a
       LEFT JOIN edu.institutes i ON i.id = a.institute_id
       ${where}
       ${order}
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params,
    );

    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map(({ _total_count, ...row }) => row),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }
}

export const operatorRepository = new OperatorRepository();
