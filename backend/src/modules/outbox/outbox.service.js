import { withOperatorTransaction } from '../../database/transaction.js';
import { logger } from '../../shared/logger/logger.js';
import { outboxRepository } from './outbox.repository.js';

const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
const handlers = new Map();

/**
 * Registers the delivery handler for an event type. A handler receives the claimed event, may open its
 * own transactions, and must do external I/O (email, SMS) outside any transaction.
 */
export const registerOutboxHandler = (eventType, handler) => {
  handlers.set(eventType, handler);
};

/** Records an event in the caller's open transaction. Payloads must never contain secrets. */
export const enqueueOutboxEvent = (event) => outboxRepository.enqueue(event);

const backoffSeconds = (attempts) => Math.min(30 * 2 ** (attempts - 1), 3600);

/** Delivers due events once. Safe to run concurrently (rows are claimed with SKIP LOCKED). */
export const dispatchOutbox = async ({ limit = 20 } = {}) => {
  const claimed = await withOperatorTransaction(() => outboxRepository.claimDue(limit, LEASE_SECONDS), {
    actor: 'system:outbox',
    reason: 'claim due outbox events',
  });

  const summary = { delivered: 0, failed: 0, dead: 0 };
  for (const event of claimed) {
    const handler = handlers.get(event.eventType);
    let errorCode = null;
    try {
      if (!handler) throw Object.assign(new Error('No handler'), { code: 'NO_HANDLER' });
      await handler(event);
    } catch (err) {
      errorCode = String(err?.code || 'DELIVERY_FAILED').slice(0, 100);
      logger.warn('Outbox delivery failed', { eventType: event.eventType, eventId: event.id, errorCode });
    }

    await withOperatorTransaction(
      async () => {
        if (!errorCode) {
          await outboxRepository.markDelivered(event.id);
          summary.delivered += 1;
          return;
        }
        const dead = event.attempts >= MAX_ATTEMPTS;
        await outboxRepository.markFailed(event.id, {
          errorCode,
          retryInSeconds: backoffSeconds(event.attempts),
          dead,
        });
        summary[dead ? 'dead' : 'failed'] += 1;
      },
      { actor: 'system:outbox', reason: 'record outbox delivery result' },
    );
  }
  return summary;
};
