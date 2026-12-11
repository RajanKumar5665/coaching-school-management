import crypto from 'node:crypto';

import { env } from '../../config/env.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';

/**
 * Authenticated encryption for stored secrets (operator TOTP secrets now; dedicated database URLs in
 * Phase 2). Local provider: AES-256-GCM with keys from SECRETS_ENCRYPTION_KEYS ("keyId:base64key,...")
 * and SECRETS_ACTIVE_KEY_ID. Production replaces this adapter with an external KMS behind the same
 * two functions; keys never live in the database. Ciphertext format: v1.<iv>.<tag>.<data> (base64url).
 */
const parseKeys = () => {
  const keys = new Map();
  for (const entry of env.SECRETS_ENCRYPTION_KEYS.split(',')) {
    const [keyId, material] = entry.split(':');
    const key = Buffer.from(material ?? '', 'base64');
    if (!keyId || key.length !== 32) {
      throw new Error('SECRETS_ENCRYPTION_KEYS must contain keyId:base64(32-byte key) entries.');
    }
    keys.set(keyId, key);
  }
  if (!keys.has(env.SECRETS_ACTIVE_KEY_ID)) {
    throw new Error('SECRETS_ACTIVE_KEY_ID does not match a configured key.');
  }
  return keys;
};

const KEYS = parseKeys();

const decryptFailed = () =>
  new AppError('Stored secret could not be decrypted.', {
    statusCode: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    isOperational: false,
  });

/** @param {string} plaintext @param {string} aad binds the ciphertext to its owner (e.g. a row id) */
export const encryptSecret = (plaintext, aad) => {
  const keyId = env.SECRETS_ACTIVE_KEY_ID;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEYS.get(keyId), iv);
  cipher.setAAD(Buffer.from(String(aad)));
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    keyId,
    ciphertext: ['v1', iv, tag, data]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.'),
  };
};

export const decryptSecret = ({ ciphertext, keyId }, aad) => {
  const key = KEYS.get(keyId);
  const [versionTag, iv, tag, data] = String(ciphertext).split('.');
  if (!key || versionTag !== 'v1' || !iv || !tag || !data) throw decryptFailed();
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(String(aad)));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw decryptFailed();
  }
};
