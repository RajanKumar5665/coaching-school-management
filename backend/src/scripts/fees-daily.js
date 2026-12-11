import { queryRows } from '../database/query.js';
import { disconnectDatabase } from '../database/pool.js';
import { withDetachedRoutedTransaction, withOperatorTransaction } from '../database/transaction.js';
import { billCurrentPeriodAsSystem } from '../modules/fee/fee-recurring.service.js';
import { applyLateFeesAsSystem } from '../modules/fee/fee.service.js';
import { logger } from '../shared/logger/logger.js';

// Daily finance run for every provisioned institute: bills the current period of each active recurring fee
// (safe to repeat; a student is billed once per fee and period), then adds late fees to overdue invoices.
// Run daily: `npm run fees:daily` (BullMQ replaces this when Redis is enabled).
const ACTOR = 'system:fees-daily';
const institutes = await withOperatorTransaction(
  () => queryRows(`SELECT institute_id FROM edu.provisioning_jobs WHERE status = 'ACTIVE' ORDER BY institute_id`),
  { reason: 'fees daily: list provisioned institutes', actor: ACTOR },
);

let invoices = 0;
let lateFees = 0;
let failed = 0;
try {
  for (const { institute_id: instituteId } of institutes) {
    try {
      // Separate transactions: a late-fee failure must not undo the period's invoices.
      invoices += await withDetachedRoutedTransaction(instituteId, ACTOR, () =>
        billCurrentPeriodAsSystem(instituteId, ACTOR),
      );
      lateFees += await withDetachedRoutedTransaction(instituteId, ACTOR, () =>
        applyLateFeesAsSystem(instituteId, ACTOR),
      );
    } catch (err) {
      failed += 1;
      logger.warn('Fees daily run failed for an institute', { instituteId, reason: err?.code || err?.name });
    }
  }
  logger.info('Fees daily run finished', { institutes: institutes.length, invoices, lateFees, failed });
} finally {
  await disconnectDatabase();
}
