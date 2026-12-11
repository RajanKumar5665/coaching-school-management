import { queryOne, queryRows } from '../../database/query.js';

// Institute dashboards. Every query runs in the caller's tenant transaction, so the institute policy and the
// branch scope (app.branch_scope) decide which rows count: switching branch narrows every figure here.
// `today` is the institute's local date (Asia/Kolkata), passed in so all blocks agree on it.

const MONTHS = (count) =>
  `generate_series(date_trunc('month', $1::date) - INTERVAL '${count - 1} months', date_trunc('month', $1::date), '1 month')`;

class DashboardRepository {
  /** Students admitted per month (admission date), last 12 months. */
  async admissionTrend(today) {
    return queryRows(
      `SELECT to_char(m.month, 'YYYY-MM') AS month, COUNT(s.id)::int AS count
         FROM ${MONTHS(12)} AS m(month)
         LEFT JOIN edu.students s ON s.deleted_at IS NULL AND date_trunc('month', s.admission_date) = m.month
        GROUP BY m.month ORDER BY m.month`,
      [today],
    );
  }

  /** Active students per class (schools) or course (coaching), largest first. */
  async strength(isSchool) {
    return isSchool
      ? queryRows(
          `SELECT COALESCE(st.name, 'No class') AS label, COUNT(*)::int AS value
             FROM edu.students s LEFT JOIN edu.standards st ON st.id = s.standard_id
            WHERE s.deleted_at IS NULL AND s.status = 'ACTIVE'
            GROUP BY st.name, st.display_order ORDER BY st.display_order NULLS LAST, label LIMIT 20`,
        )
      : queryRows(
          `SELECT COALESCE(c.name, 'No course') AS label, COUNT(*)::int AS value
             FROM edu.students s LEFT JOIN edu.courses c ON c.id = s.course_id
            WHERE s.deleted_at IS NULL AND s.status = 'ACTIVE'
            GROUP BY c.name ORDER BY value DESC, label LIMIT 20`,
        );
  }

  /** Active students per branch (only meaningful when the caller sees more than one branch). */
  async branchStrength() {
    return queryRows(
      `SELECT b.name AS label, COUNT(s.id)::int AS value
         FROM edu.branches b
         LEFT JOIN edu.students s ON s.branch_id = b.id AND s.deleted_at IS NULL AND s.status = 'ACTIVE'
        WHERE edu.branch_visible(b.id)
        GROUP BY b.id, b.name, b.is_default ORDER BY b.is_default DESC, b.name`,
    );
  }

  /** Daily student attendance (marked records), last 14 days. */
  async attendanceTrend(today) {
    return queryRows(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
              COUNT(a.id) FILTER (WHERE a.status IN ('PRESENT', 'LATE'))::int AS present,
              COUNT(a.id)::int AS marked
         FROM generate_series($1::date - 13, $1::date, '1 day') AS d(day)
         LEFT JOIN edu.student_attendance a ON a.attendance_date = d.day
        GROUP BY d.day ORDER BY d.day`,
      [today],
    );
  }

  /** Today's attendance per class/section (schools) or course/batch (coaching). */
  async groupAttendanceToday(today, isSchool) {
    return isSchool
      ? queryRows(
          `SELECT st.name || ' ' || sec.name AS label,
                  COUNT(a.id) FILTER (WHERE a.status IN ('PRESENT', 'LATE'))::int AS present,
                  COUNT(a.id)::int AS marked
             FROM edu.student_attendance a
             JOIN edu.sections sec ON sec.id = a.section_id
             JOIN edu.standards st ON st.id = sec.standard_id
            WHERE a.attendance_date = $1
            GROUP BY st.name, st.display_order, sec.name ORDER BY st.display_order, sec.name LIMIT 30`,
          [today],
        )
      : queryRows(
          `SELECT c.name || ' · ' || b.name AS label,
                  COUNT(a.id) FILTER (WHERE a.status IN ('PRESENT', 'LATE'))::int AS present,
                  COUNT(a.id)::int AS marked
             FROM edu.student_attendance a
             JOIN edu.batches b ON b.id = a.batch_id
             JOIN edu.courses c ON c.id = b.course_id
            WHERE a.attendance_date = $1
            GROUP BY c.name, b.name ORDER BY c.name, b.name LIMIT 30`,
          [today],
        );
  }

  /** Staff check-ins today by status (first shift of each member). */
  async staffAttendanceToday(today) {
    return queryOne(
      `SELECT COUNT(*) FILTER (WHERE status = 'PRESENT')::int AS present,
              COUNT(*) FILTER (WHERE status = 'LATE')::int AS late,
              COUNT(*) FILTER (WHERE status = 'HALF_DAY')::int AS half_day,
              COUNT(*)::int AS checked_in
         FROM edu.staff_attendance WHERE attendance_date = $1 AND shift_number = 1`,
      [today],
    );
  }

  /** Fee payments received per month, last 6 months. */
  async collectionTrend(today) {
    return queryRows(
      `SELECT to_char(m.month, 'YYYY-MM') AS month, COALESCE(SUM(p.amount_paise), 0)::bigint AS amount_paise
         FROM ${MONTHS(6)} AS m(month)
         LEFT JOIN edu.payment_transactions p
           ON date_trunc('month', (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date) = m.month
        GROUP BY m.month ORDER BY m.month`,
      [today],
    );
  }

  async recentAdmissions() {
    return queryRows(
      `SELECT s.id, s.student_code, s.full_name, s.admission_date, COALESCE(st.name, c.name) AS group_name
         FROM edu.students s
         LEFT JOIN edu.standards st ON st.id = s.standard_id
         LEFT JOIN edu.courses c ON c.id = s.course_id
        WHERE s.deleted_at IS NULL
        ORDER BY s.admission_date DESC, s.created_at DESC LIMIT 6`,
    );
  }

  async pendingAdmissionRequests() {
    return queryRows(
      `SELECT r.id, r.full_name, r.source, r.created_at, COALESCE(st.name, c.name) AS group_name
         FROM edu.admission_requests r
         LEFT JOIN edu.standards st ON st.id = r.standard_id
         LEFT JOIN edu.courses c ON c.id = r.course_id
        WHERE r.status = 'PENDING'
        ORDER BY r.created_at LIMIT 6`,
    );
  }

  /** Oldest overdue invoices with something left to pay. */
  async overdueInvoices(today) {
    return queryRows(
      `SELECT i.id, i.invoice_number, i.due_date, s.full_name AS student_name,
              (i.gross_paise - i.discount_paise + i.late_fee_paise - i.paid_paise)::bigint AS balance_paise
         FROM edu.invoices i JOIN edu.students s ON s.id = i.student_id
        WHERE i.status IN ('UNPAID', 'PARTIALLY_PAID') AND i.due_date < $1
        ORDER BY i.due_date LIMIT 6`,
      [today],
    );
  }

  /** Latest audited changes by people in this institute (not system jobs). */
  async recentActivity() {
    return queryRows(
      `SELECT id, action, resource_type, created_at FROM edu.audit_logs
        WHERE actor LIKE 'user:%' ORDER BY created_at DESC LIMIT 8`,
    );
  }

  async currentSession() {
    return queryOne(
      `SELECT id, name, starts_on, ends_on FROM edu.academic_sessions
        WHERE is_current AND deleted_at IS NULL LIMIT 1`,
    );
  }
}

export const dashboardRepository = new DashboardRepository();
