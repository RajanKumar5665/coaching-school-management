import { queryRows } from '../database/query.js';
import { disconnectDatabase } from '../database/pool.js';
import { withDetachedRoutedTransaction, withOperatorTransaction } from '../database/transaction.js';
import { closeExpiredAttempts } from '../modules/examination/online-exam.service.js';
import { logger } from '../shared/logger/logger.js';

// Grades online-test attempts whose time ran out without a submit (the student closed the tab), so their
// marks appear without waiting for the exam to move to review. Safe to repeat.
// Run every few minutes: `npm run exams:finalize` (BullMQ replaces this when Redis is enabled).
const ACTOR = 'system:exams-finalize';
const institutes = await withOperatorTransaction(
  () => queryRows(`SELECT institute_id FROM edu.provisioning_jobs WHERE status = 'ACTIVE' ORDER BY institute_id`),
  { reason: 'exams finalize: list provisioned institutes', actor: ACTOR },
);

let closed = 0;
let failed = 0;
try {
  for (const { institute_id: instituteId } of institutes) {
    try {
      closed += await withDetachedRoutedTransaction(instituteId, ACTOR, () =>
        closeExpiredAttempts(instituteId, { enteredBy: ACTOR }),
      );
    } catch (err) {
      failed += 1;
      logger.warn('Exams finalize failed for an institute', { instituteId, reason: err?.code || err?.name });
    }
  }
  logger.info('Exams finalize finished', { institutes: institutes.length, closed, failed });
} finally {
  await disconnectDatabase();
}
