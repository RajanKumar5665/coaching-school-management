import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

export const structureMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'name',
    'branch_id',
    'category_id',
    'academic_session_id',
    'standard_id',
    'course_id',
    'total_paise',
    'late_fee_paise',
    'is_active',
    'version',
    'created_at',
    'updated_at',
  ],
});

export const invoiceMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'invoice_number',
    'student_id',
    'fee_structure_id',
    'installment_id',
    'category_id',
    'recurring_fee_id',
    'billing_period',
    'description',
    'due_date',
    'gross_paise',
    'discount_paise',
    'late_fee_paise',
    'paid_paise',
    'status',
    'cancel_reason',
    'version',
    'created_at',
    'updated_at',
  ],
});

class FeeRepository {
  // Structures ---------------------------------------------------------------

  async createStructure(instituteId, s) {
    const row = await queryOne(
      `INSERT INTO edu.fee_structures
         (institute_id, name, academic_session_id, standard_id, course_id, total_paise, late_fee_paise, category_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        instituteId,
        s.name,
        s.academicSessionId ?? null,
        s.standardId ?? null,
        s.courseId ?? null,
        s.totalPaise,
        s.lateFeePaise ?? 0,
        s.categoryId ?? null,
      ],
    );
    return structureMapper.toEntity(row);
  }

  async createInstallments(instituteId, structureId, installments) {
    return queryRows(
      `INSERT INTO edu.fee_installments (institute_id, fee_structure_id, sequence, label, due_date, amount_paise)
       SELECT $1, $2, i.sequence, i.label, i.due_date, i.amount_paise
       FROM jsonb_to_recordset($3::jsonb) AS i(sequence int, label text, due_date date, amount_paise bigint)
       RETURNING id, sequence, label, due_date AS "dueDate", amount_paise AS "amountPaise"`,
      [
        instituteId,
        structureId,
        JSON.stringify(
          installments.map((it, idx) => ({
            sequence: idx + 1,
            label: it.label,
            due_date: it.dueDate,
            amount_paise: it.amountPaise,
          })),
        ),
      ],
    );
  }

  async findStructure(instituteId, structureId) {
    const row = await queryOne(`SELECT * FROM edu.fee_structures WHERE institute_id = $1 AND id = $2`, [
      instituteId,
      structureId,
    ]);
    return structureMapper.toEntity(row);
  }

  async listInstallments(instituteId, structureId) {
    return queryRows(
      `SELECT id, sequence, label, due_date AS "dueDate", amount_paise AS "amountPaise"
       FROM edu.fee_installments WHERE institute_id = $1 AND fee_structure_id = $2 ORDER BY sequence`,
      [instituteId, structureId],
    );
  }

  async paginateStructures(instituteId, { page, limit, isActive }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT f.*, COUNT(*) OVER() AS _total_count,
              (SELECT COUNT(*)::int FROM edu.fee_installments i WHERE i.institute_id = f.institute_id AND i.fee_structure_id = f.id) AS installment_count
       FROM edu.fee_structures f
       WHERE f.institute_id = $1 AND ($2::boolean IS NULL OR f.is_active = $2)
       ORDER BY f.created_at DESC LIMIT $3 OFFSET $4`,
      [instituteId, isActive ?? null, pg.limit, pg.offset],
    );
    return {
      items: rows.map((r) => structureMapper.toEntity(r)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  async updateStructure(instituteId, structureId, { name, isActive, lateFeePaise }, version) {
    const row = await queryOne(
      `UPDATE edu.fee_structures
       SET name = COALESCE($4, name), is_active = COALESCE($5, is_active), late_fee_paise = COALESCE($6, late_fee_paise),
           version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING *`,
      [instituteId, structureId, version, name ?? null, isActive ?? null, lateFeePaise ?? null],
    );
    return structureMapper.toEntity(row);
  }

  // Discounts ----------------------------------------------------------------

  async createDiscount(instituteId, d, createdBy) {
    return queryOne(
      `INSERT INTO edu.student_fee_discounts
         (institute_id, student_id, fee_structure_id, discount_type, amount_paise, percent_bps, reason, created_by,
          recurring_fee_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, student_id AS "studentId", fee_structure_id AS "feeStructureId",
                 recurring_fee_id AS "recurringFeeId", discount_type AS "discountType",
                 amount_paise AS "amountPaise", percent_bps AS "percentBps", reason, created_at AS "createdAt"`,
      [
        instituteId,
        d.studentId,
        d.feeStructureId ?? null,
        d.discountType,
        d.amountPaise ?? null,
        d.percentBps ?? null,
        d.reason,
        createdBy,
        d.recurringFeeId ?? null,
      ],
    );
  }

  async listDiscounts(instituteId, studentId) {
    return queryRows(
      `SELECT d.id, d.student_id AS "studentId", d.fee_structure_id AS "feeStructureId", f.name AS "feeStructureName",
              d.recurring_fee_id AS "recurringFeeId", r.name AS "recurringFeeName", d.discount_type AS "discountType",
              d.amount_paise AS "amountPaise", d.percent_bps AS "percentBps", d.reason, d.created_at AS "createdAt"
       FROM edu.student_fee_discounts d
       LEFT JOIN edu.fee_structures f ON f.institute_id = d.institute_id AND f.id = d.fee_structure_id
       LEFT JOIN edu.recurring_fees r ON r.institute_id = d.institute_id AND r.id = d.recurring_fee_id
       WHERE d.institute_id = $1 AND d.student_id = $2 ORDER BY d.created_at`,
      [instituteId, studentId],
    );
  }

  /** Discounts per student for one structure (structure-specific plus student-wide ones). */
  async discountsForStructure(instituteId, structureId, studentIds) {
    return queryRows(
      `SELECT student_id AS "studentId", discount_type AS "discountType", amount_paise AS "amountPaise", percent_bps AS "percentBps"
       FROM edu.student_fee_discounts
       WHERE institute_id = $1 AND student_id = ANY($3::uuid[]) AND recurring_fee_id IS NULL
         AND (fee_structure_id IS NULL OR fee_structure_id = $2)`,
      [instituteId, structureId, studentIds],
    );
  }

  /** Active students the structure targets (by standard/course; all active students when untargeted). */
  async targetStudentIds(instituteId, structure, explicitIds) {
    const rows = await queryRows(
      `SELECT id FROM edu.students
       WHERE institute_id = $1 AND status = 'ACTIVE' AND deleted_at IS NULL
         AND branch_id = $5
         AND ($2::uuid IS NULL OR standard_id = $2)
         AND ($3::uuid IS NULL OR course_id = $3)
         AND ($4::uuid[] IS NULL OR id = ANY($4::uuid[]))`,
      [instituteId, structure.standardId, structure.courseId, explicitIds, structure.branchId],
    );
    return rows.map((r) => r.id);
  }

  // Invoices -----------------------------------------------------------------

  /** Idempotent: an installment is invoiced at most once per student (partial unique index). */
  async insertInvoices(instituteId, invoices) {
    return queryRows(
      `INSERT INTO edu.invoices
         (institute_id, invoice_number, student_id, fee_structure_id, installment_id, category_id, description,
          due_date, gross_paise, discount_paise, status)
       SELECT $1, '', i.student_id, i.fee_structure_id, i.installment_id, i.category_id, i.description, i.due_date,
              i.gross_paise, i.discount_paise, i.status::edu.invoice_status
       FROM jsonb_to_recordset($2::jsonb) AS i(student_id uuid, fee_structure_id uuid, installment_id uuid,
            category_id uuid, description text, due_date date, gross_paise bigint, discount_paise bigint, status text)
       ON CONFLICT (institute_id, student_id, installment_id) WHERE installment_id IS NOT NULL AND status <> 'CANCELLED'
       DO NOTHING
       RETURNING id`,
      [instituteId, JSON.stringify(invoices)],
    );
  }

  async createAdHocInvoice(instituteId, { studentId, description, dueDate, grossPaise, categoryId }) {
    const row = await queryOne(
      `INSERT INTO edu.invoices (institute_id, invoice_number, student_id, description, due_date, gross_paise, category_id)
       VALUES ($1, '', $2, $3, $4, $5, $6) RETURNING *`,
      [instituteId, studentId, description, dueDate, grossPaise, categoryId ?? null],
    );
    return invoiceMapper.toEntity(row);
  }

  async lockInvoice(instituteId, invoiceId) {
    const row = await queryOne(`SELECT * FROM edu.invoices WHERE institute_id = $1 AND id = $2 FOR UPDATE`, [
      instituteId,
      invoiceId,
    ]);
    return invoiceMapper.toEntity(row);
  }

  async findInvoice(instituteId, invoiceId) {
    const row = await queryOne(
      `SELECT i.*, s.full_name AS student_name, s.student_code
       FROM edu.invoices i JOIN edu.students s ON s.institute_id = i.institute_id AND s.id = i.student_id
       WHERE i.institute_id = $1 AND i.id = $2`,
      [instituteId, invoiceId],
    );
    return row && { ...invoiceMapper.toEntity(row), studentName: row.student_name, studentCode: row.student_code };
  }

  /** Letterhead of fee documents: the institute's name and contact details. */
  async findLetterhead(instituteId) {
    return queryOne(`SELECT name, code, address, phone, email FROM edu.institutes WHERE id = $1`, [instituteId]);
  }

  /** Payments made against one invoice, oldest first, with their receipt numbers and refunded amounts. */
  async listInvoicePayments(instituteId, invoiceId) {
    return queryRows(
      `SELECT p.id, p.amount_paise AS "amountPaise", p.method, p.reference, p.paid_at AS "paidAt",
              r.id AS "receiptId", r.receipt_number AS "receiptNumber",
              (SELECT COALESCE(sum(f.amount_paise), 0) FROM edu.fee_refunds f
                WHERE f.institute_id = p.institute_id AND f.payment_transaction_id = p.id)::bigint AS "refundedPaise"
       FROM edu.payment_transactions p
       LEFT JOIN edu.fee_receipts r ON r.institute_id = p.institute_id AND r.payment_transaction_id = p.id
       WHERE p.institute_id = $1 AND p.invoice_id = $2
       ORDER BY p.paid_at, p.id`,
      [instituteId, invoiceId],
    );
  }

  async setInvoicePaid(instituteId, invoiceId, paidPaise, status) {
    const row = await queryOne(
      `UPDATE edu.invoices SET paid_paise = $3, status = $4, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 RETURNING *`,
      [instituteId, invoiceId, paidPaise, status],
    );
    return invoiceMapper.toEntity(row);
  }

  async cancelInvoice(instituteId, invoiceId, reason, version) {
    const row = await queryOne(
      `UPDATE edu.invoices SET status = 'CANCELLED', cancel_reason = $4, version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND id = $2 AND version = $3 AND paid_paise = 0 AND status <> 'CANCELLED'
       RETURNING *`,
      [instituteId, invoiceId, version, reason],
    );
    return invoiceMapper.toEntity(row);
  }

  /** Adds the late fee of the invoice's structure or recurring fee once to overdue open invoices. */
  async applyLateFees(instituteId, today) {
    return queryRows(
      `WITH due AS (
         SELECT i.id, COALESCE(f.late_fee_paise, r.late_fee_paise, 0) AS late_fee
           FROM edu.invoices i
           LEFT JOIN edu.fee_structures f ON f.institute_id = i.institute_id AND f.id = i.fee_structure_id
           LEFT JOIN edu.recurring_fees r ON r.institute_id = i.institute_id AND r.id = i.recurring_fee_id
          WHERE i.institute_id = $1 AND i.status IN ('UNPAID', 'PARTIALLY_PAID') AND i.late_fee_paise = 0
            AND i.due_date < $2::date
       )
       UPDATE edu.invoices i
          SET late_fee_paise = due.late_fee, version = i.version + 1, updated_at = now()
         FROM due
        WHERE i.institute_id = $1 AND i.id = due.id AND due.late_fee > 0
       RETURNING i.id`,
      [instituteId, today],
    );
  }

  async paginateInvoices(
    instituteId,
    { page, limit, studentId, status, dueFrom, dueTo, studentIds, categoryId, recurringFeeId },
  ) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT i.*, s.full_name AS student_name, s.student_code, c.name AS category_name, COUNT(*) OVER() AS _total_count
       FROM edu.invoices i JOIN edu.students s ON s.institute_id = i.institute_id AND s.id = i.student_id
       LEFT JOIN edu.fee_categories c ON c.institute_id = i.institute_id AND c.id = i.category_id
       WHERE i.institute_id = $1
         AND ($9::uuid IS NULL OR i.category_id = $9)
         AND ($10::uuid IS NULL OR i.recurring_fee_id = $10)
         AND ($2::uuid IS NULL OR i.student_id = $2)
         AND ($3::edu.invoice_status IS NULL OR i.status = $3)
         AND ($4::date IS NULL OR i.due_date >= $4)
         AND ($5::date IS NULL OR i.due_date <= $5)
         AND ($6::uuid[] IS NULL OR i.student_id = ANY($6::uuid[]))
       ORDER BY i.due_date, i.invoice_number
       LIMIT $7 OFFSET $8`,
      [
        instituteId,
        studentId ?? null,
        status ?? null,
        dueFrom ?? null,
        dueTo ?? null,
        studentIds ?? null,
        pg.limit,
        pg.offset,
        categoryId ?? null,
        recurringFeeId ?? null,
      ],
    );
    return {
      items: rows.map((r) => ({
        ...invoiceMapper.toEntity(r),
        studentName: r.student_name,
        studentCode: r.student_code,
        categoryName: r.category_name,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  // Payments, receipts, refunds (insert-only) -----------------------------------

  async insertPayment(instituteId, p) {
    return queryOne(
      `INSERT INTO edu.payment_transactions
         (institute_id, invoice_id, student_id, amount_paise, method, reference, recorded_by, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()))
       RETURNING id, invoice_id AS "invoiceId", student_id AS "studentId", amount_paise AS "amountPaise", method,
                 reference, paid_at AS "paidAt", created_at AS "createdAt"`,
      [
        instituteId,
        p.invoiceId,
        p.studentId,
        p.amountPaise,
        p.method,
        p.reference ?? null,
        p.recordedBy,
        p.paidAt ?? null,
      ],
    );
  }

  async insertReceipt(instituteId, paymentId) {
    return queryOne(
      `INSERT INTO edu.fee_receipts (institute_id, payment_transaction_id, receipt_number)
       VALUES ($1, $2, '') RETURNING id, receipt_number AS "receiptNumber", issued_at AS "issuedAt"`,
      [instituteId, paymentId],
    );
  }

  async findPaymentWithRefunds(instituteId, paymentId) {
    return queryOne(
      `SELECT p.id, p.invoice_id AS "invoiceId", p.amount_paise AS "amountPaise",
              COALESCE((SELECT sum(r.amount_paise) FROM edu.fee_refunds r
                        WHERE r.institute_id = p.institute_id AND r.payment_transaction_id = p.id), 0)::bigint AS "refundedPaise"
       FROM edu.payment_transactions p WHERE p.institute_id = $1 AND p.id = $2`,
      [instituteId, paymentId],
    );
  }

  async insertRefund(instituteId, { paymentId, amountPaise, reason, refundedBy }) {
    return queryOne(
      `INSERT INTO edu.fee_refunds (institute_id, payment_transaction_id, amount_paise, reason, refunded_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, payment_transaction_id AS "paymentId", amount_paise AS "amountPaise", reason, created_at AS "createdAt"`,
      [instituteId, paymentId, amountPaise, reason, refundedBy],
    );
  }

  async paginatePayments(instituteId, { page, limit, studentId, from, to }) {
    const pg = normalizePagination({ page, limit });
    const rows = await queryRows(
      `SELECT p.id, p.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", p.student_id AS "studentId",
              s.full_name AS "studentName", p.amount_paise AS "amountPaise", p.method, p.reference, p.paid_at AS "paidAt",
              r.id AS "receiptId", r.receipt_number AS "receiptNumber",
              COALESCE((SELECT sum(f.amount_paise) FROM edu.fee_refunds f
                        WHERE f.institute_id = p.institute_id AND f.payment_transaction_id = p.id), 0)::bigint AS "refundedPaise",
              COUNT(*) OVER() AS _total_count
       FROM edu.payment_transactions p
       JOIN edu.invoices i ON i.institute_id = p.institute_id AND i.id = p.invoice_id
       JOIN edu.students s ON s.institute_id = p.institute_id AND s.id = p.student_id
       LEFT JOIN edu.fee_receipts r ON r.institute_id = p.institute_id AND r.payment_transaction_id = p.id
       WHERE p.institute_id = $1
         AND ($2::uuid IS NULL OR p.student_id = $2)
         AND ($3::date IS NULL OR p.paid_at >= $3::date)
         AND ($4::date IS NULL OR p.paid_at < $4::date + 1)
       ORDER BY p.paid_at DESC LIMIT $5 OFFSET $6`,
      [instituteId, studentId ?? null, from ?? null, to ?? null, pg.limit, pg.offset],
    );
    return {
      items: rows.map(({ _total_count, ...r }) => r),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total: rows[0]?._total_count ?? 0 }),
    };
  }

  async findReceipt(instituteId, receiptId) {
    return queryOne(
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.issued_at AS "issuedAt",
              p.id AS "paymentId", p.student_id AS "studentId", p.amount_paise AS "amountPaise", p.method,
              p.reference, p.paid_at AS "paidAt",
              i.invoice_number AS "invoiceNumber", i.description, i.gross_paise AS "invoiceGrossPaise",
              i.discount_paise AS "invoiceDiscountPaise", i.late_fee_paise AS "invoiceLateFeePaise",
              i.paid_paise AS "invoicePaidPaise", i.status AS "invoiceStatus",
              i.due_date AS "invoiceDueDate", i.created_at AS "invoiceDate",
              s.full_name AS "studentName", s.student_code AS "studentCode",
              inst.name AS "instituteName", inst.code AS "instituteCode", inst.address AS "instituteAddress",
              inst.phone AS "institutePhone", inst.email AS "instituteEmail"
       FROM edu.fee_receipts r
       JOIN edu.payment_transactions p ON p.institute_id = r.institute_id AND p.id = r.payment_transaction_id
       JOIN edu.invoices i ON i.institute_id = p.institute_id AND i.id = p.invoice_id
       JOIN edu.students s ON s.institute_id = p.institute_id AND s.id = p.student_id
       JOIN edu.institutes inst ON inst.id = r.institute_id
       WHERE r.institute_id = $1 AND r.id = $2`,
      [instituteId, receiptId],
    );
  }

  /** Collections and dues, aggregated in SQL. */
  async summary(instituteId, { from, to, today }) {
    return queryOne(
      `SELECT
         (SELECT COALESCE(sum(amount_paise), 0) FROM edu.payment_transactions
           WHERE institute_id = $1 AND paid_at >= $2::date AND paid_at < $3::date + 1)::bigint AS "collectedPaise",
         (SELECT COALESCE(sum(amount_paise), 0) FROM edu.fee_refunds
           WHERE institute_id = $1 AND created_at >= $2::date AND created_at < $3::date + 1)::bigint AS "refundedPaise",
         (SELECT COALESCE(sum(gross_paise - discount_paise + late_fee_paise - paid_paise), 0) FROM edu.invoices
           WHERE institute_id = $1 AND status IN ('UNPAID', 'PARTIALLY_PAID'))::bigint AS "outstandingPaise",
         (SELECT COALESCE(sum(gross_paise - discount_paise + late_fee_paise - paid_paise), 0) FROM edu.invoices
           WHERE institute_id = $1 AND status IN ('UNPAID', 'PARTIALLY_PAID') AND due_date < $4::date)::bigint AS "overduePaise",
         (SELECT COUNT(*) FROM edu.invoices
           WHERE institute_id = $1 AND status IN ('UNPAID', 'PARTIALLY_PAID') AND due_date < $4::date)::int AS "overdueInvoices"`,
      [instituteId, from, to, today],
    );
  }
}

export const feeRepository = new FeeRepository();
