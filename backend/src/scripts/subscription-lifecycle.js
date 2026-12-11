import { disconnectDatabase } from '../database/pool.js';
import { runSubscriptionLifecycle } from '../modules/subscription/subscription.service.js';
import { logger } from '../shared/logger/logger.js';

// Moves lapsed subscriptions to GRACE_PERIOD / EXPIRED. Schedule daily (BullMQ repeatable job once Redis is set up).
try {
  const result = await runSubscriptionLifecycle();
  logger.info('Subscription lifecycle sweep finished', result);
} finally {
  await disconnectDatabase();
}
