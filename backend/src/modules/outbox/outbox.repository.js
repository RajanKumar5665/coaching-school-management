import { queryOne, queryRows } from '../../database/query.js';

class OutboxRepository {
  /** Idempotent: a repeated idempotency key is ignored. */
  async enqueue({ instituteId = null, eventType, aggregateId, idempotencyKey, payload = {} }) {
    return queryOne(
      `INSERT INTO edu.outbox_events (institute_id, event_type, aggregate_id, idempotency_key, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [instituteId, eventType, aggregateId, idempotencyKey, JSON.stringify(payload)],
    );
  }

  /**
   * Claims due events: SKIP LOCKED lets several dispatchers run without double-processing, and the
   * lease (next_attempt_at pushed forward) stops a crashed dispatcher's events being lost.
   */
  async claimDue(limit, leaseSeconds) {
    return queryRows(
      `UPDATE edu.outbox_events o
       SET attempts = o.attempts + 1, next_attempt_at = now() + make_interval(secs => $2)
       FROM (
         SELECT id FROM edu.outbox_events
         WHERE status IN ('PENDING', 'FAILED') AND next_attempt_at <= now()
         ORDER BY created_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       ) due
       WHERE o.id = due.id
       RETURNING o.id, o.institute_id AS "instituteId", o.event_type AS "eventType", o.aggregate_id AS "aggregateId",
                 o.payload, o.attempts`,
      [limit, leaseSeconds],
    );
  }

  async markDelivered(id) {
    await queryOne(
      `UPDATE edu.outbox_events SET status = 'DELIVERED', delivered_at = now(), last_error_code = NULL WHERE id = $1 RETURNING id`,
      [id],
    );
  }

  async markFailed(id, { errorCode, retryInSeconds, dead }) {
    await queryOne(
      `UPDATE edu.outbox_events
       SET status = $2, last_error_code = $3, next_attempt_at = now() + make_interval(secs => $4)
       WHERE id = $1 RETURNING id`,
      [id, dead ? 'DEAD' : 'FAILED', errorCode, retryInSeconds],
    );
  }
}

export const outboxRepository = new OutboxRepository();
