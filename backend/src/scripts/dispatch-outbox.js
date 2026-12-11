import { disconnectDatabase } from '../database/pool.js';
import '../modules/invitation/invitation.service.js';
import { dispatchOutbox } from '../modules/outbox/outbox.service.js';
import { logger } from '../shared/logger/logger.js';

// Delivers due outbox events. `npm run outbox:dispatch` runs once; add --watch to keep polling
// (a BullMQ repeatable job replaces this when Redis is enabled).
const watch = process.argv.includes('--watch');
const INTERVAL_MS = 5_000;

try {
  do {
    const summary = await dispatchOutbox({ limit: 50 });
    if (summary.delivered + summary.failed + summary.dead > 0) logger.info('Outbox dispatch', summary);
    if (watch) await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
  } while (watch);
} finally {
  await disconnectDatabase();
}
