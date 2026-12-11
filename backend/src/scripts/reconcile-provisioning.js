import { configureSecretDecryptor } from '../database/database-manager.js';
import { disconnectDatabase } from '../database/pool.js';
import { decryptSecret } from '../integrations/keys/key-provider.integration.js';
import '../modules/invitation/invitation.service.js';
import { reconcileProvisioning } from '../modules/institute/institute.service.js';
import { logger } from '../shared/logger/logger.js';

// Resumes provisioning jobs stuck in PROVISIONING (e.g. a crash after the tenant commit). Schedule every
// few minutes. Idempotent: re-running never creates a second institute, identity or invitation.
configureSecretDecryptor(decryptSecret);
try {
  const results = await reconcileProvisioning({ olderThanSeconds: 300 });
  logger.info('Provisioning reconciliation finished', { resumed: results.length, results });
} finally {
  await disconnectDatabase();
}
