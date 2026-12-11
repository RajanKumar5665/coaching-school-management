import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { SUBSCRIPTION_SORTABLE } from './subscription.constants.js';

export const planMapper = createMapper({
  columns: [
    'id',
    'code',
    'name',
    'monthly_price_paise',
    'student_limit',
    'teacher_limit',
    'storage_limit_mb',
    'notification_credits',
    'custom_domain_allowed',
    'features',
    'is_active',
    'created_at',
    'updated_at',
  ],
});

export const subscriptionMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'plan_id',
    'status',
    'starts_at',
    'ends_at',
    'grace_ends_at',
    'trial_ends_at',
    'auto_renew',
    'version',
    'created_at',
    'updated_at',
  ],
});

export const platformPaymentMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'subscription_id',
    'amount_paise',
    'currency',
    'provider',
    'status',
    'provider_order_id',
    'provider_payment_id',
    'invoice_number',
    'paid_at',
    'metadata',
    'created_at',
  ],
});

class SubscriptionRepository {
  async listPlans({ includeInactive = false } = {}) {
    const where = includeInactive ? '' : 'WHERE is_active = true';
    const rows = await queryRows(`SELECT * FROM edu.subscription_plans ${where} ORDER BY monthly_price_paise ASC`);
    return rows.map((r) => planMapper.toEntity(r));
  }

  async findPlanById(planId) {
    const row = await queryOne(`SELECT * FROM edu.subscription_plans WHERE id = $1 LIMIT 1`, [planId]);
    return planMapper.toEntity(row);
  }

  async findPlanByCode(code) {
    const row = await queryOne(`SELECT * FROM edu.subscription_plans WHERE code = $1 LIMIT 1`, [code]);
    return planMapper.toEntity(row);
  }

  async createPlan(payload) {
    const row = await queryOne(
      `INSERT INTO edu.subscription_plans (
         code, name, monthly_price_paise, student_limit, teacher_limit,
         storage_limit_mb, notification_credits, custom_domain_allowed, features, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       RETURNING *`,
      [
        payload.code,
        payload.name,
        payload.monthlyPricePaise,
        payload.studentLimit,
        payload.teacherLimit,
        payload.storageLimitMb,
        payload.notificationCredits,
        payload.customDomainAllowed,
        JSON.stringify(payload.features || {}),
        payload.isActive ?? true,
      ],
    );
    return planMapper.toEntity(row);
  }

  async updatePlan(planId, payload) {
    const sets = [];
    const params = [];
    let idx = 1;

    for (const [key, val] of Object.entries(payload)) {
      if (val === undefined) {
        continue;
      }
      const col = planMapper.toColumn(key);
      if (!col || col === 'id' || col === 'code') {
        continue;
      }
      if (col === 'features') {
        sets.push(`${col} = $${idx}::jsonb`);
        params.push(JSON.stringify(val));
      } else {
        sets.push(`${col} = $${idx}`);
        params.push(val);
      }
      idx += 1;
    }

    sets.push('updated_at = now()');
    params.push(planId);

    const row = await queryOne(
      `UPDATE edu.subscription_plans SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`,
      params,
    );
    return planMapper.toEntity(row);
  }

  async createSubscription({
    instituteId,
    planId,
    status,
    startsAt,
    endsAt,
    graceEndsAt = null,
    trialEndsAt = null,
    autoRenew = true,
  }) {
    const row = await queryOne(
      `INSERT INTO edu.subscriptions (
         institute_id, plan_id, status, starts_at, ends_at, grace_ends_at, trial_ends_at, auto_renew
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [instituteId, planId, status, startsAt, endsAt, graceEndsAt, trialEndsAt, autoRenew],
    );
    return subscriptionMapper.toEntity(row);
  }

  async findLatestByInstitute(instituteId) {
    return queryOne(
      `SELECT
         s.*,
         p.code AS plan_code,
         p.name AS plan_name,
         p.monthly_price_paise,
         p.student_limit,
         p.teacher_limit,
         p.storage_limit_mb,
         p.notification_credits,
         p.custom_domain_allowed,
         p.features AS plan_features
       FROM edu.subscriptions s
       JOIN edu.subscription_plans p ON p.id = s.plan_id
       WHERE s.institute_id = $1
       ORDER BY s.created_at DESC
       LIMIT 1`,
      [instituteId],
    );
  }

  async findById(subscriptionId) {
    const row = await queryOne(`SELECT * FROM edu.subscriptions WHERE id = $1 LIMIT 1`, [subscriptionId]);
    return subscriptionMapper.toEntity(row);
  }

  async updateSubscription(subscriptionId, { planId, status, endsAt, graceEndsAt, autoRenew }, expectedVersion) {
    const sets = ['version = version + 1', 'updated_at = now()'];
    const params = [];
    let idx = 1;

    if (planId !== undefined) {
      sets.push(`plan_id = $${idx}`);
      params.push(planId);
      idx += 1;
    }
    if (status !== undefined) {
      sets.push(`status = $${idx}`);
      params.push(status);
      idx += 1;
    }
    if (endsAt !== undefined) {
      sets.push(`ends_at = $${idx}`);
      params.push(endsAt);
      idx += 1;
    }
    if (graceEndsAt !== undefined) {
      sets.push(`grace_ends_at = $${idx}`);
      params.push(graceEndsAt);
      idx += 1;
    }
    if (autoRenew !== undefined) {
      sets.push(`auto_renew = $${idx}`);
      params.push(autoRenew);
      idx += 1;
    }

    params.push(subscriptionId, expectedVersion);
    const row = await queryOne(
      `UPDATE edu.subscriptions
       SET ${sets.join(', ')}
       WHERE id = $${idx} AND version = $${idx + 1}
       RETURNING *`,
      params,
    );
    return subscriptionMapper.toEntity(row);
  }

  async paginateSubscriptions({ page, limit, sortBy, sortOrder, status, instituteId }) {
    const pg = normalizePagination({ page, limit });
    const conditions = [];
    const params = [];
    let idx = 1;

    if (status) {
      conditions.push(`s.status = $${idx}`);
      params.push(status);
      idx += 1;
    }
    if (instituteId) {
      conditions.push(`s.institute_id = $${idx}`);
      params.push(instituteId);
      idx += 1;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const order = buildOrderBy(sortBy, sortOrder, SUBSCRIPTION_SORTABLE, 'createdAt');
    params.push(pg.limit, pg.offset);

    const rows = await queryRows(
      `SELECT
         s.*,
         i.code AS institute_code,
         i.name AS institute_name,
         p.code AS plan_code,
         p.name AS plan_name,
         p.monthly_price_paise,
         COUNT(*) OVER() AS _total_count
       FROM edu.subscriptions s
       JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL
       JOIN edu.subscription_plans p ON p.id = s.plan_id
       ${where}
       ${order}
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params,
    );

    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => ({
        ...subscriptionMapper.toEntity(r),
        instituteCode: r.institute_code,
        instituteName: r.institute_name,
        planCode: r.plan_code,
        planName: r.plan_name,
        monthlyPricePaise: r.monthly_price_paise,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async createPlatformPayment({
    instituteId,
    subscriptionId,
    amountPaise,
    provider,
    status,
    providerOrderId = null,
    providerPaymentId = null,
    metadata = {},
  }) {
    const row = await queryOne(
      `INSERT INTO edu.platform_payments (
         institute_id, subscription_id, amount_paise, provider, status,
         provider_order_id, provider_payment_id, invoice_number, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, '', $8::jsonb)
       RETURNING *`,
      [
        instituteId,
        subscriptionId,
        amountPaise,
        provider,
        status,
        providerOrderId,
        providerPaymentId,
        JSON.stringify(metadata),
      ],
    );
    return platformPaymentMapper.toEntity(row);
  }

  async lockById(subscriptionId) {
    const row = await queryOne(`SELECT * FROM edu.subscriptions WHERE id = $1 FOR UPDATE`, [subscriptionId]);
    return subscriptionMapper.toEntity(row);
  }

  async applyPaidExtension(subscriptionId, { planId, endsAt, graceEndsAt }) {
    const row = await queryOne(
      `UPDATE edu.subscriptions
       SET plan_id = $1, status = 'ACTIVE', ends_at = $2, grace_ends_at = $3, trial_ends_at = NULL,
           version = version + 1, updated_at = now()
       WHERE id = $4
       RETURNING *`,
      [planId, endsAt, graceEndsAt, subscriptionId],
    );
    return subscriptionMapper.toEntity(row);
  }

  // Effective entitlement: status must be active-like AND the grace window must not have lapsed.
  async findEffectiveEntitlement(instituteId) {
    return queryOne(
      `SELECT
         s.id AS subscription_id,
         s.status,
         s.ends_at,
         s.grace_ends_at,
         p.code AS plan_code,
         p.student_limit,
         p.teacher_limit,
         p.custom_domain_allowed,
         (s.status IN ('TRIAL', 'ACTIVE', 'GRACE_PERIOD')
           AND now() <= COALESCE(s.grace_ends_at, s.ends_at)) AS is_entitled
       FROM edu.subscriptions s
       JOIN edu.subscription_plans p ON p.id = s.plan_id
       WHERE s.institute_id = $1
       ORDER BY s.created_at DESC
       LIMIT 1`,
      [instituteId],
    );
  }

  // Serialises concurrent limit checks for one institute + metric until the surrounding transaction ends.
  async lockUsageMetric(instituteId, metric) {
    await queryOne(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`plan_limit:${instituteId}:${metric}`]);
  }

  async countActiveMembersByRole(instituteId, roleCode) {
    const row = await queryOne(
      `SELECT COUNT(*)::int AS total
       FROM edu.institute_members m
       JOIN edu.roles r ON r.id = m.role_id
       WHERE m.institute_id = $1 AND r.code = $2 AND m.status = 'ACTIVE' AND m.deleted_at IS NULL`,
      [instituteId, roleCode],
    );
    return row?.total ?? 0;
  }

  async markLapsedSubscriptions() {
    const movedToGrace = await queryRows(
      `UPDATE edu.subscriptions
       SET status = 'GRACE_PERIOD', version = version + 1, updated_at = now()
       WHERE status IN ('TRIAL', 'ACTIVE') AND ends_at < now()
         AND grace_ends_at IS NOT NULL AND grace_ends_at >= now()
       RETURNING id, institute_id`,
    );
    const expired = await queryRows(
      `UPDATE edu.subscriptions
       SET status = 'EXPIRED', version = version + 1, updated_at = now()
       WHERE status IN ('TRIAL', 'ACTIVE', 'GRACE_PERIOD') AND COALESCE(grace_ends_at, ends_at) < now()
       RETURNING id, institute_id`,
    );
    return { movedToGrace, expired };
  }

  async listPaymentsByInstitute(instituteId, { page, limit }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT *, COUNT(*) OVER() AS _total_count
       FROM edu.platform_payments
       WHERE institute_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [instituteId, pg.limit, pg.offset],
    );
    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => platformPaymentMapper.toEntity(r)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }
}

export const subscriptionRepository = new SubscriptionRepository();
