import { queryRows } from '../database/query.js';
import { disconnectDatabase } from '../database/pool.js';
import { withOperatorTransaction } from '../database/transaction.js';
import { processDueImportJobs } from '../modules/student/student-import.service.js';
import { logger } from '../shared/logger/logger.js';

// Retries student import jobs that the API process did not finish (crash, restart, storage outage).
// `npm run imports:process` runs once; add --watch to keep polling (BullMQ replaces this with Redis).
const watch = process.argv.includes('--watch');
const INTERVAL_MS = 15_000;

const activeInstitutes = () =>
  withOperatorTransaction(
    () => queryRows(`SELECT institute_id FROM edu.provisioning_jobs WHERE status = 'ACTIVE' ORDER BY institute_id`),
    { reason: 'student import worker: list provisioned institutes', actor: 'system:student-import' },
  );

try {
  do {
    let processed = 0;
    for (const { institute_id: instituteId } of await activeInstitutes()) {
      try {
        processed += await processDueImportJobs(instituteId);
      } catch (err) {
        logger.warn('Import sweep failed for an institute', { instituteId, reason: err?.code || err?.name });
      }
    }
    if (processed > 0) logger.info('Student imports processed', { processed });
    if (watch) await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
  } while (watch);
} finally {
  await disconnectDatabase();
}
