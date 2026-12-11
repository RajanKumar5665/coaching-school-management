import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { inBatchSql } from '../student/batch-enrollment.repository.js';

// Tenant store. RLS: institute policy; recurring fees also carry branch scope (from their class, course or
// batch, else the request's branch).

const CATEGORY_SELECT = `
  SELECT id, name, description, is_active AS "isActive", version,
         created_at AS "createdAt", updated_at AS "updatedAt"
    FROM edu.fee_categories`;

const RECURRING_SELECT = `
  SELECT r.id, r.name, r.category_id AS "categoryId", c.name AS "categoryName",
         r.standard_id AS "standardId", st.name AS "standardName",
         r.course_id AS "courseId", co.name AS "courseName",
         r.batch_id AS "batchId", b.name AS "batchName", bc.name AS "batchCourseName",
         r.branch_id AS "branchId", r.amount_paise AS "amountPaise", r.frequency, r.due_day AS "dueDay",
         to_char(r.start_month, 'YYYY-MM-DD') AS "startMonth", to_char(r.end_month, 'YYYY-MM-DD') AS "endMonth",
         r.late_fee_paise AS "lateFeePaise", r.is_active AS "isActive", r.version,
         r.created_at AS "createdAt", r.updated_at AS "updatedAt"
    FROM edu.recurring_fees r
    LEFT JOIN edu.fee_categories c ON c.institute_id = r.institute_id AND c.id = r.category_id
    LEFT JOIN edu.standards st ON st.institute_id = r.institute_id AND st.id = r.standard_id
    LEFT JOIN edu.courses co ON co.institute_id = r.institute_id AND co.id = r.course_id
    LEFT JOIN edu.batches b ON b.institute_id = r.institute_id AND b.id = r.batch_id
    LEFT JOIN edu.courses bc ON bc.institute_id = b.institute_id AND bc.id = b.course_id`;

class FeeRecurringRepository {
  // Categories ---------------------------------------------------------------

  listCategories(instituteId, { includeInactive = true } = {}) {
    return queryRows(`${CATEGORY_SELECT} WHERE institute_id = $1 AND ($2::boolean OR is_active) ORDER BY lower(name)`, [
      instituteId,
      includeInactive,
    ]);
  }

  findCategory(instituteId, categoryId) {
    return queryOne(`${CATEGORY_SELECT} WHERE institute_id = $1 AND id = $2`, [instituteId, categoryId]);
  }

  createCategory(instituteId, { name, description }) {
    return queryOne(
      `INSERT INTO edu.fee_categories (institute_id, name, description) VALUES ($1, $2, $3)
       RETURNING id, name, description, is_active AS "isActive", version, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [instituteId, name, description ?? null],
    );
  }

  updateCategory(instituteId, categoryId, { name, description, isActive }, version) {
    return queryOne(
      `UPDATE edu.fee_categories
          SET name = COALESCE($4, name),
              description = CASE WHEN $5::boolean THEN $6 ELSE description END,
              is_active = COALESCE($7, is_active),
              version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3
       RETURNING id, name, description, is_active AS "isActive", version, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [
        instituteId,
        categoryId,
        version,
        name ?? null,
        description !== undefined,
        description ?? null,
        isActive ?? null,
      ],
    );
  }

  // Recurring fees -----------------------------------------------------------

  async paginateRecurring(instituteId, { page, limit, isActive }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT x.*, COUNT(*) OVER() AS _total_count FROM (${RECURRING_SELECT}
        WHERE r.institute_id = $1 AND ($2::boolean IS NULL OR r.is_active = $2)) x
       ORDER BY x."isActive" DESC, lower(x.name) LIMIT $3 OFFSET $4`,
      [instituteId, isActive ?? null, pg.limit, pg.offset],
    );
    return {
      items: rows.map(({ _total_count, ...r }) => r),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  findRecurring(instituteId, recurringFeeId) {
    return queryOne(`${RECURRING_SELECT} WHERE r.institute_id = $1 AND r.id = $2`, [instituteId, recurringFeeId]);
  }

  /** Active recurring fees whose window covers the period (cadence is checked by the service). */
  listActiveRecurringFor(instituteId, period, recurringFeeId) {
    return queryRows(
      `${RECURRING_SELECT}
        WHERE r.institute_id = $1 AND r.is_active AND r.start_month <= $2::date
          AND (r.end_month IS NULL OR r.end_month >= $2::date)
          AND ($3::uuid IS NULL OR r.id = $3)
        ORDER BY lower(r.name)`,
      [instituteId, period, recurringFeeId ?? null],
    );
  }

  async createRecurring(instituteId, f) {
    const row = await queryOne(
      `INSERT INTO edu.recurring_fees
         (institute_id, name, category_id, standard_id, course_id, batch_id, amount_paise, frequency, due_day,
          start_month, end_month, late_fee_paise)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        instituteId,
        f.name,
        f.categoryId ?? null,
        f.standardId ?? null,
        f.courseId ?? null,
        f.batchId ?? null,
        f.amountPaise,
        f.frequency,
        f.dueDay,
        f.startMonth,
        f.endMonth ?? null,
        f.lateFeePaise ?? 0,
      ],
    );
    return this.findRecurring(instituteId, row.id);
  }

  async updateRecurring(instituteId, recurringFeeId, changes, version) {
    const has = (key) => Object.hasOwn(changes, key);
    const row = await queryOne(
      `UPDATE edu.recurring_fees
          SET name = COALESCE($4, name),
              category_id = CASE WHEN $5::boolean THEN $6::uuid ELSE category_id END,
              amount_paise = COALESCE($7, amount_paise),
              due_day = COALESCE($8, due_day),
              end_month = CASE WHEN $9::boolean THEN $10::date ELSE end_month END,
              late_fee_paise = COALESCE($11, late_fee_paise),
              is_active = COALESCE($12, is_active),
              version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3
       RETURNING id`,
      [
        instituteId,
        recurringFeeId,
        version,
        changes.name ?? null,
        has('categoryId'),
        changes.categoryId ?? null,
        changes.amountPaise ?? null,
        changes.dueDay ?? null,
        has('endMonth'),
        changes.endMonth ?? null,
        changes.lateFeePaise ?? null,
        changes.isActive ?? null,
      ],
    );
    return row && this.findRecurring(instituteId, recurringFeeId);
  }

  /** Last period invoiced for each recurring fee (for the list's "last billed" column). */
  lastBilledPeriods(instituteId, ids) {
    return queryRows(
      `SELECT recurring_fee_id AS "recurringFeeId", to_char(max(billing_period), 'YYYY-MM-DD') AS "lastPeriod",
              COUNT(*)::int AS "invoiceCount"
         FROM edu.invoices
        WHERE institute_id = $1 AND recurring_fee_id = ANY($2::uuid[]) AND status <> 'CANCELLED'
        GROUP BY recurring_fee_id`,
      [instituteId, ids],
    );
  }

  /**
   * Active students a recurring fee bills for a period: in the fee's branch, in its class, course or batch (extra
   * batch enrollments count), admitted before the period ends.
   */
  async targetStudentIds(instituteId, fee, periodEndDate) {
    const rows = await queryRows(
      `SELECT s.id FROM edu.students s
        WHERE s.institute_id = $1 AND s.status = 'ACTIVE' AND s.deleted_at IS NULL
          AND s.branch_id = $2
          AND s.admission_date <= $3::date
          AND ($4::uuid IS NULL OR s.standard_id = $4)
          AND ($5::uuid IS NULL OR s.course_id = $5)
          AND ($6::uuid IS NULL OR ${inBatchSql('s', '$6::uuid')})`,
      [instituteId, fee.branchId, periodEndDate, fee.standardId, fee.courseId, fee.batchId],
    );
    return rows.map((r) => r.id);
  }

  /** Discounts that apply to a recurring fee: aimed at it, plus student-wide percentage scholarships. */
  discountsForRecurring(instituteId, recurringFeeId, studentIds) {
    return queryRows(
      `SELECT student_id AS "studentId", discount_type AS "discountType", amount_paise AS "amountPaise",
              percent_bps AS "percentBps"
         FROM edu.student_fee_discounts
        WHERE institute_id = $1 AND student_id = ANY($3::uuid[])
          AND (recurring_fee_id = $2
               OR (recurring_fee_id IS NULL AND fee_structure_id IS NULL AND discount_type = 'PERCENT'))`,
      [instituteId, recurringFeeId, studentIds],
    );
  }

  /** Idempotent: a student is billed once per recurring fee and period (partial unique index). */
  insertRecurringInvoices(instituteId, invoices) {
    return queryRows(
      `INSERT INTO edu.invoices
         (institute_id, invoice_number, student_id, recurring_fee_id, billing_period, category_id, description,
          due_date, gross_paise, discount_paise, status)
       SELECT $1, '', i.student_id, i.recurring_fee_id, i.billing_period, i.category_id, i.description, i.due_date,
              i.gross_paise, i.discount_paise, i.status::edu.invoice_status
         FROM jsonb_to_recordset($2::jsonb) AS i(student_id uuid, recurring_fee_id uuid, billing_period date,
              category_id uuid, description text, due_date date, gross_paise bigint, discount_paise bigint, status text)
       ON CONFLICT (institute_id, student_id, recurring_fee_id, billing_period)
         WHERE recurring_fee_id IS NOT NULL AND status <> 'CANCELLED'
       DO NOTHING
       RETURNING id`,
      [instituteId, JSON.stringify(invoices)],
    );
  }
}

export const feeRecurringRepository = new FeeRecurringRepository();
