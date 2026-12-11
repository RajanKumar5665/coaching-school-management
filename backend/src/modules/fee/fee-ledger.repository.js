import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { inBatchSql } from '../student/batch-enrollment.repository.js';

// Read-only finance views, aggregated in SQL. RLS (institute + branch scope) decides which rows count.

const OPEN = `i.status IN ('UNPAID', 'PARTIALLY_PAID')`;
const BALANCE = `(i.gross_paise - i.discount_paise + i.late_fee_paise - i.paid_paise)`;

class FeeLedgerRepository {
  /**
   * One student's statement: invoices and late fees are debits; discounts, payments and cancellations credits;
   * refunds debits again. The running balance ends at the student's outstanding amount.
   */
  ledgerEntries(instituteId, studentId) {
    return queryRows(
      `WITH entries AS (
         SELECT i.created_at::date AS entry_date, 1 AS seq, i.created_at AS at, i.id::text AS ref_id,
                'INVOICE' AS type, i.invoice_number AS reference, i.description,
                to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.gross_paise AS debit, 0::bigint AS credit
           FROM edu.invoices i WHERE i.institute_id = $1 AND i.student_id = $2
         UNION ALL
         SELECT i.created_at::date, 2, i.created_at, i.id::text, 'DISCOUNT', i.invoice_number,
                'Discount on ' || i.description, NULL, 0, i.discount_paise
           FROM edu.invoices i WHERE i.institute_id = $1 AND i.student_id = $2 AND i.discount_paise > 0
         UNION ALL
         SELECT i.due_date + 1, 3, (i.due_date + 1)::timestamptz, i.id::text, 'LATE_FEE', i.invoice_number,
                'Late fee on ' || i.description, NULL, i.late_fee_paise, 0
           FROM edu.invoices i WHERE i.institute_id = $1 AND i.student_id = $2 AND i.late_fee_paise > 0
         UNION ALL
         SELECT p.paid_at::date, 4, p.paid_at, p.id::text, 'PAYMENT', COALESCE(r.receipt_number, i.invoice_number),
                'Payment (' || p.method::text || ') for ' || i.invoice_number, NULL, 0, p.amount_paise
           FROM edu.payment_transactions p
           JOIN edu.invoices i ON i.institute_id = p.institute_id AND i.id = p.invoice_id
           LEFT JOIN edu.fee_receipts r ON r.institute_id = p.institute_id AND r.payment_transaction_id = p.id
          WHERE p.institute_id = $1 AND p.student_id = $2
         UNION ALL
         SELECT f.created_at::date, 5, f.created_at, f.id::text, 'REFUND', i.invoice_number,
                'Refund: ' || f.reason, NULL, f.amount_paise, 0
           FROM edu.fee_refunds f
           JOIN edu.payment_transactions p ON p.institute_id = f.institute_id AND p.id = f.payment_transaction_id
           JOIN edu.invoices i ON i.institute_id = p.institute_id AND i.id = p.invoice_id
          WHERE f.institute_id = $1 AND p.student_id = $2
         UNION ALL
         SELECT i.updated_at::date, 6, i.updated_at, i.id::text, 'CANCELLATION', i.invoice_number,
                'Cancelled: ' || COALESCE(i.cancel_reason, i.description), NULL, 0,
                i.gross_paise - i.discount_paise + i.late_fee_paise
           FROM edu.invoices i WHERE i.institute_id = $1 AND i.student_id = $2 AND i.status = 'CANCELLED'
       )
       SELECT to_char(entry_date, 'YYYY-MM-DD') AS "date", type, reference, description, due_date AS "dueDate",
              debit AS "debitPaise", credit AS "creditPaise",
              SUM(debit - credit) OVER (ORDER BY entry_date, at, seq, ref_id ROWS UNBOUNDED PRECEDING)::bigint
                AS "balancePaise"
         FROM entries
        ORDER BY entry_date, at, seq, ref_id`,
      [instituteId, studentId],
    );
  }

  ledgerTotals(instituteId, studentId, today) {
    return queryOne(
      `SELECT
         COALESCE(sum(i.gross_paise) FILTER (WHERE i.status <> 'CANCELLED'), 0)::bigint AS "billedPaise",
         COALESCE(sum(i.discount_paise) FILTER (WHERE i.status <> 'CANCELLED'), 0)::bigint AS "discountPaise",
         COALESCE(sum(i.late_fee_paise) FILTER (WHERE i.status <> 'CANCELLED'), 0)::bigint AS "lateFeePaise",
         COALESCE(sum(${BALANCE}) FILTER (WHERE ${OPEN}), 0)::bigint AS "outstandingPaise",
         COALESCE(sum(${BALANCE}) FILTER (WHERE ${OPEN} AND i.due_date < $3::date), 0)::bigint AS "overduePaise",
         (SELECT COALESCE(sum(p.amount_paise), 0) FROM edu.payment_transactions p
           WHERE p.institute_id = $1 AND p.student_id = $2)::bigint AS "paidPaise",
         (SELECT COALESCE(sum(f.amount_paise), 0) FROM edu.fee_refunds f
            JOIN edu.payment_transactions p ON p.institute_id = f.institute_id AND p.id = f.payment_transaction_id
           WHERE f.institute_id = $1 AND p.student_id = $2)::bigint AS "refundedPaise"
         FROM edu.invoices i WHERE i.institute_id = $1 AND i.student_id = $2`,
      [instituteId, studentId, today],
    );
  }

  /** Students with something to pay, worst first. */
  async paginateDues(instituteId, { page, limit, search, standardId, courseId, batchId, overdueOnly, today }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT s.id AS "studentId", s.full_name AS "studentName", s.student_code AS "studentCode",
              COALESCE(st.name || COALESCE(' – ' || se.name, ''), co.name || COALESCE(' – ' || b.name, '')) AS "className",
              d.open_invoices AS "openInvoices", d.outstanding AS "outstandingPaise", d.overdue AS "overduePaise",
              to_char(d.oldest_due, 'YYYY-MM-DD') AS "oldestDueDate",
              COUNT(*) OVER() AS _total_count
         FROM (
           SELECT i.student_id,
                  COUNT(*)::int AS open_invoices,
                  sum(${BALANCE})::bigint AS outstanding,
                  COALESCE(sum(${BALANCE}) FILTER (WHERE i.due_date < $2::date), 0)::bigint AS overdue,
                  min(i.due_date) AS oldest_due
             FROM edu.invoices i
            WHERE i.institute_id = $1 AND ${OPEN}
            GROUP BY i.student_id
         ) d
         JOIN edu.students s ON s.institute_id = $1 AND s.id = d.student_id
         LEFT JOIN edu.standards st ON st.institute_id = s.institute_id AND st.id = s.standard_id
         LEFT JOIN edu.sections se ON se.institute_id = s.institute_id AND se.id = s.section_id
         LEFT JOIN edu.courses co ON co.institute_id = s.institute_id AND co.id = s.course_id
         LEFT JOIN edu.batches b ON b.institute_id = s.institute_id AND b.id = s.batch_id
        WHERE ($3::text IS NULL OR s.full_name ILIKE '%' || $3 || '%' OR s.student_code ILIKE '%' || $3 || '%')
          AND ($4::uuid IS NULL OR s.standard_id = $4)
          AND ($5::uuid IS NULL OR s.course_id = $5)
          AND ($6::uuid IS NULL OR ${inBatchSql('s', '$6::uuid')})
          AND (NOT $7::boolean OR d.overdue > 0)
        ORDER BY d.overdue DESC, d.outstanding DESC, s.full_name
        LIMIT $8 OFFSET $9`,
      [
        instituteId,
        today,
        search ?? null,
        standardId ?? null,
        courseId ?? null,
        batchId ?? null,
        overdueOnly ?? false,
        pg.limit,
        pg.offset,
      ],
    );
    return {
      items: rows.map(({ _total_count, ...r }) => r),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  /** Billed, collected and outstanding per fee category (uncategorised as one row). */
  categoryBreakdown(instituteId, { from, to }) {
    return queryRows(
      `SELECT c.id AS "categoryId", COALESCE(c.name, 'Uncategorised') AS "categoryName",
              COALESCE(sum(i.gross_paise - i.discount_paise + i.late_fee_paise)
                FILTER (WHERE i.status <> 'CANCELLED' AND i.due_date BETWEEN $2::date AND $3::date), 0)::bigint AS "billedPaise",
              COALESCE(sum(${BALANCE}) FILTER (WHERE ${OPEN}), 0)::bigint AS "outstandingPaise",
              COALESCE((SELECT sum(p.amount_paise) FROM edu.payment_transactions p
                         JOIN edu.invoices pi ON pi.institute_id = p.institute_id AND pi.id = p.invoice_id
                        WHERE p.institute_id = $1 AND pi.category_id IS NOT DISTINCT FROM c.id
                          AND p.paid_at >= $2::date AND p.paid_at < $3::date + 1), 0)::bigint AS "collectedPaise"
         FROM edu.invoices i
         LEFT JOIN edu.fee_categories c ON c.institute_id = i.institute_id AND c.id = i.category_id
        WHERE i.institute_id = $1
        GROUP BY c.id, c.name
        ORDER BY "categoryName"`,
      [instituteId, from, to],
    );
  }
}

export const feeLedgerRepository = new FeeLedgerRepository();
