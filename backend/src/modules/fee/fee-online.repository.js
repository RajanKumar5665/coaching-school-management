import { queryOne, queryRows } from '../../database/query.js';

const ORDER_COLUMNS = `id, invoice_id AS "invoiceId", student_id AS "studentId", provider_order_id AS "providerOrderId",
  amount_paise AS "amountPaise", status, payment_transaction_id AS "paymentTransactionId",
  failure_reason AS "failureReason", created_by AS "createdBy", version, created_at AS "createdAt",
  updated_at AS "updatedAt"`;

/** Online (Razorpay) fee orders in the tenant store, and their central webhook routes. */
class FeeOnlineRepository {
  async createOrder(instituteId, o) {
    return queryOne(
      `INSERT INTO edu.fee_payment_orders (institute_id, invoice_id, student_id, provider_order_id, amount_paise, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${ORDER_COLUMNS}`,
      [instituteId, o.invoiceId, o.studentId, o.providerOrderId, o.amountPaise, o.createdBy],
    );
  }

  async findOrder(instituteId, orderId) {
    return queryOne(`SELECT ${ORDER_COLUMNS} FROM edu.fee_payment_orders WHERE institute_id = $1 AND id = $2`, [
      instituteId,
      orderId,
    ]);
  }

  async listForInvoice(instituteId, invoiceId) {
    return queryRows(
      `SELECT ${ORDER_COLUMNS} FROM edu.fee_payment_orders
        WHERE institute_id = $1 AND invoice_id = $2 ORDER BY created_at DESC LIMIT 50`,
      [instituteId, invoiceId],
    );
  }

  async lockByProviderOrderId(instituteId, providerOrderId) {
    return queryOne(
      `SELECT ${ORDER_COLUMNS} FROM edu.fee_payment_orders
        WHERE institute_id = $1 AND provider_order_id = $2 FOR UPDATE`,
      [instituteId, providerOrderId],
    );
  }

  async markPaid(instituteId, orderId, paymentTransactionId) {
    return queryOne(
      `UPDATE edu.fee_payment_orders
          SET status = 'PAID', payment_transaction_id = $3, failure_reason = NULL, version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 RETURNING ${ORDER_COLUMNS}`,
      [instituteId, orderId, paymentTransactionId],
    );
  }

  async markFailed(instituteId, orderId, reason) {
    return queryOne(
      `UPDATE edu.fee_payment_orders
          SET status = 'FAILED', failure_reason = $3, version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND status = 'CREATED' RETURNING ${ORDER_COLUMNS}`,
      [instituteId, orderId, reason],
    );
  }

  /** Records a provider-captured fee payment; provider_payment_id is UNIQUE, so a payment lands once. */
  async insertProviderPayment(instituteId, p) {
    return queryOne(
      `INSERT INTO edu.payment_transactions
         (institute_id, invoice_id, student_id, amount_paise, method, reference, provider_payment_id, recorded_by)
       VALUES ($1, $2, $3, $4, 'RAZORPAY', $5, $5, $6)
       RETURNING id, invoice_id AS "invoiceId", student_id AS "studentId", amount_paise AS "amountPaise", method,
                 reference, paid_at AS "paidAt", created_at AS "createdAt"`,
      [instituteId, p.invoiceId, p.studentId, p.amountPaise, p.providerPaymentId, p.recordedBy ?? null],
    );
  }

  // Central (main database) ------------------------------------------------------

  async insertRoute(instituteId, providerOrderId) {
    return queryOne(
      `INSERT INTO edu.fee_order_routes (provider_order_id, institute_id) VALUES ($1, $2) RETURNING provider_order_id`,
      [providerOrderId, instituteId],
    );
  }

  /** Operator transaction (webhook): which institute owns this provider order, if any. */
  async findRoute(providerOrderId) {
    const row = await queryOne(`SELECT institute_id FROM edu.fee_order_routes WHERE provider_order_id = $1`, [
      providerOrderId,
    ]);
    return row?.institute_id ?? null;
  }
}

export const feeOnlineRepository = new FeeOnlineRepository();
