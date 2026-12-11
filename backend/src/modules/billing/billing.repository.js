import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

export const billingOrderMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'subscription_id',
    'plan_id',
    'billing_months',
    'amount_paise',
    'currency',
    'provider',
    'provider_order_id',
    'status',
    'platform_payment_id',
    'failure_reason',
    'created_by',
    'paid_at',
    'version',
    'created_at',
    'updated_at',
  ],
});

class BillingRepository {
  async createOrder({ instituteId, subscriptionId, planId, billingMonths, amountPaise, providerOrderId, createdBy }) {
    const row = await queryOne(
      `INSERT INTO edu.billing_orders (
         institute_id, subscription_id, plan_id, billing_months, amount_paise, provider_order_id, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [instituteId, subscriptionId, planId, billingMonths, amountPaise, providerOrderId, createdBy],
    );
    return billingOrderMapper.toEntity(row);
  }

  async findById(orderId) {
    const row = await queryOne(`SELECT * FROM edu.billing_orders WHERE id = $1`, [orderId]);
    return billingOrderMapper.toEntity(row);
  }

  async lockByProviderOrderId(providerOrderId) {
    const row = await queryOne(`SELECT * FROM edu.billing_orders WHERE provider_order_id = $1 FOR UPDATE`, [
      providerOrderId,
    ]);
    return billingOrderMapper.toEntity(row);
  }

  // Compare-and-set: only an unpaid order can become PAID.
  async markPaid(orderId, platformPaymentId) {
    const row = await queryOne(
      `UPDATE edu.billing_orders
       SET status = 'PAID', platform_payment_id = $2, paid_at = now(), failure_reason = NULL,
           version = version + 1, updated_at = now()
       WHERE id = $1 AND status <> 'PAID'
       RETURNING *`,
      [orderId, platformPaymentId],
    );
    return billingOrderMapper.toEntity(row);
  }

  async markFailed(providerOrderId, reason) {
    const row = await queryOne(
      `UPDATE edu.billing_orders
       SET status = 'FAILED', failure_reason = $2, version = version + 1, updated_at = now()
       WHERE provider_order_id = $1 AND status = 'CREATED'
       RETURNING *`,
      [providerOrderId, reason],
    );
    return billingOrderMapper.toEntity(row);
  }

  async paginateByInstitute(instituteId, { page, limit }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT o.*, p.code AS plan_code, p.name AS plan_name, pp.invoice_number,
              COUNT(*) OVER() AS _total_count
       FROM edu.billing_orders o
       JOIN edu.subscription_plans p ON p.id = o.plan_id
       LEFT JOIN edu.platform_payments pp ON pp.id = o.platform_payment_id
       WHERE o.institute_id = $1
       ORDER BY o.created_at DESC
       LIMIT $2 OFFSET $3`,
      [instituteId, pg.limit, pg.offset],
    );
    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => billingOrderMapper.toEntity(r)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  // Serialises deliveries of the same provider event, then reports whether it was already processed.
  async lockAndFindWebhookEvent(provider, providerEventId) {
    await queryOne(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`webhook:${provider}:${providerEventId}`]);
    return queryOne(
      `SELECT id, outcome FROM edu.payment_webhook_events WHERE provider = $1 AND provider_event_id = $2`,
      [provider, providerEventId],
    );
  }

  // Returns null when the event id was already recorded (duplicate delivery).
  async recordWebhookEvent({ provider, providerEventId, eventType, payloadSha256, outcome }) {
    return queryOne(
      `INSERT INTO edu.payment_webhook_events (provider, provider_event_id, event_type, payload_sha256, outcome)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, provider_event_id) DO NOTHING
       RETURNING id`,
      [provider, providerEventId, eventType, payloadSha256, outcome],
    );
  }
}

export const billingRepository = new BillingRepository();
