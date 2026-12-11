import { env } from '../config/env.js';
import { runMigrations } from '../database/migrator.js';
import { logger } from '../shared/logger/logger.js';

// Usage (explicit target, never a URL on the command line):
//   npm run migrate                -> main database: platform + tenant streams (MIGRATION_DATABASE_URL)
//   npm run migrate:dedicated      -> one dedicated database: tenant stream only
//                                     (DEDICATED_MIGRATION_DATABASE_URL set in the shell for this run)
const args = process.argv.slice(2);
const targetIndex = args.indexOf('--target');
const target = targetIndex >= 0 ? args[targetIndex + 1] : 'main';

if (!['main', 'dedicated'].includes(target)) {
  throw new Error('Use --target main or --target dedicated.');
}

const connectionString = target === 'main' ? env.MIGRATION_DATABASE_URL : env.DEDICATED_MIGRATION_DATABASE_URL;
if (!connectionString) {
  throw new Error(
    target === 'main'
      ? 'MIGRATION_DATABASE_URL is not set.'
      : 'DEDICATED_MIGRATION_DATABASE_URL is not set. Export it for this run only; never store it in source.',
  );
}

const applied = await runMigrations({ connectionString, target });
logger.info('Migration script finished', { target, appliedCount: applied.length, applied });
