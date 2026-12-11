import pino from 'pino';

import { env } from '../../config/env.js';

// Explicitly listed sensitive keys redacted across all log payloads.
// Note: 'email' and 'phone' are masked rather than dropped when needed, while credentials/secrets are always redacted.
export const REDACTED_KEYS = Object.freeze([
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'accessToken',
  'refreshToken',
  'refresh_token',
  'refreshTokenHash',
  'refresh_token_hash',
  'otp',
  'codeHash',
  'code_hash',
  'secret',
  'authorization',
  'cookie',
  'apiKey',
  'api_key',
  'jwt',
  'connectionString',
  'connection_string',
  'encryptedConnectionString',
  'encrypted_connection_string',
  'databaseUrl',
  'database_url',
]);

const REDACTED_SET = new Set(REDACTED_KEYS.map((k) => k.toLowerCase()));

const stripCrlf = (str) => str.replace(/[\r\n]+/g, ' ');

export const redactValue = (input, seen = new WeakSet()) => {
  if (input === null || input === undefined) {
    return input;
  }
  if (typeof input === 'string') {
    return stripCrlf(input);
  }
  if (typeof input !== 'object') {
    return input;
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: stripCrlf(input.message || ''),
      code: input.code,
      statusCode: input.statusCode,
    };
  }
  if (input instanceof Date) {
    return input.toISOString();
  }
  if (seen.has(input)) {
    return '[Circular]';
  }
  seen.add(input);

  if (Array.isArray(input)) {
    return input.map((item) => redactValue(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (REDACTED_SET.has(key.toLowerCase())) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactValue(val, seen);
    }
  }
  return out;
};

// Pino does the structured output; redactValue (above) removes secrets at any depth and strips CR/LF
// before anything is handed to it.
const base = pino({
  level: env.LOG_LEVEL,
  base: undefined,
  messageKey: 'message',
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
});

const write = (level) => (message, meta) => {
  const text = stripCrlf(String(message));
  if (meta === undefined) {
    base[level](text);
  } else {
    base[level]({ meta: redactValue(meta) }, text);
  }
};

export const logger = Object.freeze({
  debug: write('debug'),
  info: write('info'),
  warn: write('warn'),
  error: write('error'),
});
