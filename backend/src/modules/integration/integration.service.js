import { withOperatorTransaction } from '../../database/transaction.js';
import { decryptSecret, encryptSecret } from '../../integrations/keys/key-provider.integration.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { INTEGRATION_CHANNELS, INTEGRATION_PROVIDERS, providerSpec } from './integration.constants.js';
import { integrationRepository } from './integration.repository.js';

const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const notFound = () => new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('This integration changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

// The ciphertext is bound to its institute and channel: it cannot be copied to another row and decrypted.
const aadFor = (instituteId, channel) => `integration:${instituteId}:${channel}`;

const tx = (operator, reason, fn) => withOperatorTransaction(fn, { actor: `operator:${operator.actorId}`, reason });

/** The provider catalogue for the console (field names only). */
export const listProviders = () =>
  Object.fromEntries(
    INTEGRATION_CHANNELS.map((channel) => [
      channel,
      Object.entries(INTEGRATION_PROVIDERS[channel]).map(([code, spec]) => ({ code, ...spec })),
    ]),
  );

export const listIntegrations = async (instituteId, operator) =>
  tx(operator, 'view institute integrations', async () => {
    if (!(await integrationRepository.instituteExists(instituteId))) throw notFound();
    return integrationRepository.list(instituteId);
  });

const checkFields = (given, allowed, what) => {
  const unknown = Object.keys(given).filter((k) => !allowed.includes(k));
  if (unknown.length) throw invalid(`Unknown ${what} for this provider: ${unknown.join(', ')}.`);
};

/**
 * Creates or replaces the provider of one channel. Every listed setting is required. Secrets are required
 * on first save or when the provider changes; otherwise omitted secrets keep their stored values.
 */
export const saveIntegration = async (instituteId, channel, payload, operator) =>
  tx(operator, 'configure institute integration', async () => {
    const spec = providerSpec(channel, payload.provider);
    if (!spec) throw invalid(`${payload.provider} is not a supported ${channel.toLowerCase()} provider.`);
    checkFields(payload.settings, spec.settings, 'settings');
    checkFields(payload.secrets, spec.secrets, 'secrets');
    const missingSettings = spec.settings.filter((k) => !payload.settings[k]);
    if (missingSettings.length) throw invalid(`Missing settings: ${missingSettings.join(', ')}.`);
    if (!(await integrationRepository.instituteExists(instituteId))) throw notFound();

    const existing = await integrationRepository.findForUpdate(instituteId, channel);
    if (existing && payload.version === undefined) throw invalid('version is required to change this integration.');
    if (existing && existing.version !== payload.version) throw stale();

    const aad = aadFor(instituteId, channel);
    const keep = existing && existing.provider === payload.provider && existing.secret_ciphertext;
    const stored = keep
      ? JSON.parse(decryptSecret({ ciphertext: existing.secret_ciphertext, keyId: existing.secret_key_id }, aad))
      : {};
    const secrets = { ...stored, ...payload.secrets };
    const missingSecrets = spec.secrets.filter((k) => !secrets[k]);
    if (missingSecrets.length) throw invalid(`Missing secrets: ${missingSecrets.join(', ')}.`);

    const record = {
      provider: payload.provider,
      status: payload.status,
      settings: payload.settings,
      secret: encryptSecret(JSON.stringify(secrets), aad),
      secretFields: spec.secrets,
      updatedBy: `operator:${operator.actorId}`,
    };
    const saved = existing
      ? await integrationRepository.update(existing.id, existing.version, record)
      : await integrationRepository.insert({ instituteId, channel, ...record });
    if (!saved) throw stale();

    await recordAudit({
      instituteId,
      actor: `operator:${operator.actorId}`,
      action: existing ? 'INTEGRATION_UPDATED' : 'INTEGRATION_CONFIGURED',
      resourceType: 'institute_integration',
      resourceId: saved.id,
      ipAddress: operator.ipAddress ?? null,
      userAgent: operator.userAgent ?? null,
      // Names only: secret values never reach logs or audit rows.
      metadata: {
        channel,
        provider: payload.provider,
        status: payload.status,
        changedSecrets: Object.keys(payload.secrets),
      },
    });
    return saved;
  });
