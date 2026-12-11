import { queryOne, queryRows } from '../../database/query.js';

// Vendor dashboard aggregates. Central queries run on the main database as edu_operator; tenant counts run
// once per store (the main database for SHARED institutes, each dedicated database for DEDICATED ones).
// Only counts and per-institute summaries leave these queries, never tenant row contents.

const STAFF_ROLES = ['INSTITUTE_OWNER', 'PRINCIPAL', 'BRANCH_ADMIN', 'ACCOUNTANT', 'ADMISSION_STAFF', 'TEACHER'];

class OperatorDashboardRepository {
  async instituteStats() {
    return queryOne(`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
             COUNT(*) FILTER (WHERE status = 'SUSPENDED')::int AS suspended,
             COUNT(*) FILTER (WHERE status IN ('PENDING', 'PROVISIONING', 'PROVISIONING_FAILED'))::int AS provisioning,
             COUNT(*) FILTER (WHERE type = 'SCHOOL')::int AS schools,
             COUNT(*) FILTER (WHERE type = 'COACHING')::int AS coaching
        FROM edu.institutes WHERE deleted_at IS NULL`);
  }

  /** Institutes created per month for the last 12 months (months with none included). */
  async instituteGrowth() {
    return queryRows(`
      SELECT to_char(m.month, 'YYYY-MM') AS month, COUNT(i.id)::int AS count
        FROM generate_series(date_trunc('month', now()) - INTERVAL '11 months', date_trunc('month', now()), '1 month') AS m(month)
        LEFT JOIN edu.institutes i ON i.deleted_at IS NULL AND date_trunc('month', i.created_at) = m.month
       GROUP BY m.month ORDER BY m.month`);
  }

  /** Latest subscription per institute, by status. */
  async subscriptionStats() {
    return queryRows(`
      SELECT status, COUNT(*)::int AS count FROM (
        SELECT DISTINCT ON (s.institute_id) s.status
          FROM edu.subscriptions s JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL
         ORDER BY s.institute_id, s.created_at DESC) latest
       GROUP BY status ORDER BY status`);
  }

  async revenue() {
    return queryOne(`
      SELECT
        (SELECT COALESCE(SUM(p.monthly_price_paise), 0)::bigint
           FROM edu.subscriptions s
           JOIN edu.subscription_plans p ON p.id = s.plan_id
           JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL AND i.status = 'ACTIVE'
          WHERE s.status = 'ACTIVE') AS mrr_paise,
        (SELECT COUNT(*)::int FROM edu.billing_orders WHERE status = 'CREATED') AS pending_orders,
        (SELECT COALESCE(SUM(amount_paise), 0)::bigint FROM edu.billing_orders WHERE status = 'CREATED') AS pending_paise`);
  }

  async revenueTrend() {
    return queryRows(`
      SELECT to_char(m.month, 'YYYY-MM') AS month, COALESCE(SUM(p.amount_paise), 0)::bigint AS amount_paise
        FROM generate_series(date_trunc('month', now()) - INTERVAL '11 months', date_trunc('month', now()), '1 month') AS m(month)
        LEFT JOIN edu.platform_payments p ON p.status = 'CAPTURED' AND date_trunc('month', p.paid_at) = m.month
       GROUP BY m.month ORDER BY m.month`);
  }

  async moduleUsage() {
    return queryRows(`
      SELECT c.code, c.name, c.catalog_state,
             COUNT(i.id) FILTER (WHERE e.state = 'ENABLED')::int AS enabled
        FROM edu.module_catalog c
        LEFT JOIN edu.institute_module_entitlements e ON e.module_code = c.code
        LEFT JOIN edu.institutes i ON i.id = e.institute_id AND i.deleted_at IS NULL
       GROUP BY c.code, c.name, c.catalog_state, c.sort_order ORDER BY c.sort_order`);
  }

  async staffCount() {
    return queryOne(
      `SELECT COUNT(*)::int AS count
         FROM edu.institute_members m JOIN edu.roles r ON r.id = m.role_id
         JOIN edu.institutes i ON i.id = m.institute_id AND i.deleted_at IS NULL
        WHERE m.deleted_at IS NULL AND m.status = 'ACTIVE' AND r.code = ANY($1::text[])`,
      [STAFF_ROLES],
    );
  }

  /** Owners invited but not yet activated, oldest first. */
  async awaitingActivation() {
    return queryRows(`
      SELECT i.id, i.code, i.name, i.type, inv.created_at AS invited_at
        FROM edu.invitations inv JOIN edu.institutes i ON i.id = inv.institute_id AND i.deleted_at IS NULL
       WHERE inv.purpose = 'OWNER_ACTIVATION' AND inv.consumed_at IS NULL AND inv.revoked_at IS NULL
       ORDER BY inv.created_at LIMIT 20`);
  }

  async databaseRoutes() {
    return queryRows(`
      SELECT c.institute_id, c.mode, c.status, c.last_verified_at, i.code, i.name
        FROM edu.institute_database_configs c JOIN edu.institutes i ON i.id = c.institute_id AND i.deleted_at IS NULL
       ORDER BY i.name`);
  }

  async recentInstitutes() {
    return queryRows(`
      SELECT i.id, i.code, i.name, i.type, i.status, i.created_at, c.mode AS database_mode
        FROM edu.institutes i LEFT JOIN edu.institute_database_configs c ON c.institute_id = i.id
       WHERE i.deleted_at IS NULL ORDER BY i.created_at DESC LIMIT 8`);
  }

  /** Latest subscription per institute that ended (expired, suspended, cancelled) or is in grace. */
  async lapsedSubscriptions() {
    return queryRows(`
      SELECT * FROM (
        SELECT DISTINCT ON (s.institute_id) s.institute_id, i.code, i.name, s.status, s.ends_at, s.grace_ends_at,
               p.name AS plan_name
          FROM edu.subscriptions s
          JOIN edu.institutes i ON i.id = s.institute_id AND i.deleted_at IS NULL
          JOIN edu.subscription_plans p ON p.id = s.plan_id
         ORDER BY s.institute_id, s.created_at DESC) latest
       WHERE status IN ('GRACE_PERIOD', 'EXPIRED', 'SUSPENDED', 'CANCELLED')
       ORDER BY ends_at DESC LIMIT 10`);
  }

  /** Changes operators made (their own sign-ins and MFA events stay in the audit log only). */
  async recentVendorActivity() {
    return queryRows(`
      SELECT a.id, a.actor, a.action, a.resource_type, a.created_at, i.name AS institute_name
        FROM edu.audit_logs a LEFT JOIN edu.institutes i ON i.id = a.institute_id
       WHERE a.actor LIKE 'operator:%' AND a.resource_type <> 'operator_user'
       ORDER BY a.created_at DESC LIMIT 10`);
  }

  // Tenant store (run inside a transaction on that store) -------------------------------------------

  /** Branch and student counts for the given institutes in the current store. */
  async tenantCounts(instituteIds) {
    return queryOne(
      `SELECT
         (SELECT COUNT(*)::int FROM edu.branches WHERE institute_id = ANY($1::uuid[])) AS branches,
         (SELECT COUNT(*)::int FROM edu.branches WHERE institute_id = ANY($1::uuid[]) AND status = 'ACTIVE') AS active_branches,
         (SELECT COUNT(*)::int FROM edu.students WHERE institute_id = ANY($1::uuid[]) AND deleted_at IS NULL) AS students`,
      [instituteIds],
    );
  }

  async branchGrowth(instituteIds) {
    return queryRows(
      `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS count
         FROM edu.branches
        WHERE institute_id = ANY($1::uuid[]) AND created_at >= date_trunc('month', now()) - INTERVAL '11 months'
        GROUP BY 1`,
      [instituteIds],
    );
  }
}

export const operatorDashboardRepository = new OperatorDashboardRepository();
