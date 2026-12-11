import { queryRows } from '../database/query.js';
import { disconnectDatabase } from '../database/pool.js';
import { withDetachedRoutedTransaction, withOperatorTransaction } from '../database/transaction.js';
import { purgeExpiredEvidence } from '../modules/staff-attendance/staff-attendance.service.js';
import { logger } from '../shared/logger/logger.js';

// Deletes staff-attendance selfies and exact coordinates older than each institute's
// evidence_retention_days. Run daily: `npm run staff-attendance:retention` (BullMQ replaces this
// when Redis is enabled). Records, times, status, distance and accuracy are kept.
const institutes = await withOperatorTransaction(
  () => queryRows(`SELECT institute_id FROM edu.provisioning_jobs WHERE status = 'ACTIVE' ORDER BY institute_id`),
  { reason: 'staff attendance retention: list provisioned institutes', actor: 'system:staff-attendance-retention' },
);

let purged = 0;
try {
  for (const { institute_id: instituteId } of institutes) {
    try {
      purged += await withDetachedRoutedTransaction(instituteId, 'system:staff-attendance-retention', () =>
        purgeExpiredEvidence(instituteId),
      );
    } catch (err) {
      logger.warn('Retention sweep failed for an institute', { instituteId, reason: err?.code || err?.name });
    }
  }
  logger.info('Staff attendance evidence retention finished', { purged });
} finally {
  await disconnectDatabase();
}
