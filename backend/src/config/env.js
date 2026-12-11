import path from 'node:path';

import dotenv from 'dotenv';
import Joi from 'joi';

const envFile = process.env.NODE_ENV === 'test' ? '.env.test' : '.env';
dotenv.config({ path: path.resolve(import.meta.dirname, '../../', envFile) });

const envSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'staging', 'production').default('development'),
  PORT: Joi.number().integer().min(1).max(65535).default(4000),
  APP_NAME: Joi.string().trim().min(1).max(120).required(),
  PUBLIC_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  // Where institute owners/teachers sign in and activate accounts (the web app, `/`). Defaults to PUBLIC_BASE_URL.
  INSTITUTE_PORTAL_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional(),
  PLATFORM_BASE_DOMAIN: Joi.string().trim().min(3).max(120).required(),
  // How institutes' own sites are addressed: 'path' (<portal>/<web-address>, local development) or
  // 'subdomain' (<web-address>.<PLATFORM_BASE_DOMAIN>, production with a wildcard DNS record).
  INSTITUTE_SITE_MODE: Joi.string().valid('path', 'subdomain').default('path'),

  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  MIGRATION_DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .optional(),
  // Migration-only: owner credentials for one manually created dedicated database (CLI runs and tests).
  DEDICATED_MIGRATION_DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .optional(),
  // Test-only: a second dedicated database (proves two dedicated institutes never cross-route).
  DEDICATED_MIGRATION_DATABASE_URL_2: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .optional(),
  DEDICATED_MIGRATION_DATABASE_URL_3: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .optional(),

  REDIS_ENABLED: Joi.boolean().truthy('true').falsy('false').default(false),
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .when('REDIS_ENABLED', {
      is: true,
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),

  JWT_ACCESS_SECRET: Joi.string().min(32).max(256).required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).max(256).required(),
  JWT_ACCESS_EXPIRES_IN: Joi.string().trim().max(20).default('15m'),
  JWT_REFRESH_EXPIRES_IN: Joi.string().trim().max(20).default('30d'),
  QR_SIGNING_SECRET: Joi.string().min(32).max(256).required(),
  // Secret encryption (local key provider; production uses a KMS adapter). Format keyId:base64(32 bytes),...
  SECRETS_ENCRYPTION_KEYS: Joi.string()
    .trim()
    .max(2000)
    .pattern(/^[A-Za-z0-9_-]{1,40}:[A-Za-z0-9+/=]{40,64}(,[A-Za-z0-9_-]{1,40}:[A-Za-z0-9+/=]{40,64})*$/)
    .required(),
  SECRETS_ACTIVE_KEY_ID: Joi.string()
    .trim()
    .pattern(/^[A-Za-z0-9_-]{1,40}$/)
    .required(),
  MFA_ISSUER: Joi.string().trim().max(60).default('Education SaaS Operator'),

  // Dedicated tenant databases (ARCHITECTURE §3): destination policy and pool bounds.
  DEDICATED_DB_ALLOWED_HOSTS: Joi.string().trim().max(1000).allow('').default(''),
  DEDICATED_DB_ALLOWED_PORTS: Joi.string()
    .trim()
    .pattern(/^[0-9]{2,5}(,[0-9]{2,5})*$/)
    .default('5432'),
  DEDICATED_DB_ALLOW_PRIVATE_NETWORKS: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false)
    .when('NODE_ENV', { is: 'production', then: Joi.valid(false) }),
  DEDICATED_POOL_MAX_POOLS: Joi.number().integer().min(1).max(500).default(20),
  DEDICATED_POOL_MAX_CONNECTIONS: Joi.number().integer().min(1).max(50).default(5),
  DEDICATED_POOL_IDLE_MS: Joi.number().integer().min(1000).max(600000).default(30000),
  BCRYPT_ROUNDS: Joi.number().integer().min(4).max(14).default(10),

  OTP_EXPIRY_SECONDS: Joi.number().integer().min(60).max(900).default(300),
  OTP_MAX_ATTEMPTS: Joi.number().integer().min(3).max(10).default(5),
  CORS_ORIGINS: Joi.string().trim().max(1000).default('http://localhost:5173'),
  RAZORPAY_KEY_ID: Joi.string().trim().max(100).allow('').default(''),
  RAZORPAY_KEY_SECRET: Joi.string().trim().max(200).allow('').default(''),
  RAZORPAY_WEBHOOK_SECRET: Joi.string().trim().max(200).allow('').default(''),
  RAZORPAY_API_BASE_URL: Joi.string()
    .uri({ scheme: ['https'] })
    .default('https://api.razorpay.com/v1'),

  // Private object storage for student photos/documents and import files. 'disk' is for development and
  // tests only (downloads go through short-lived signed API links); production must use 's3'.
  STORAGE_DRIVER: Joi.string()
    .valid('disk', 's3')
    .default('disk')
    .when('NODE_ENV', { is: 'production', then: Joi.valid('s3') }),
  STORAGE_DISK_ROOT: Joi.string().trim().max(500).default('./storage'),
  STORAGE_SIGNING_SECRET: Joi.string()
    .min(32)
    .max(256)
    .when('STORAGE_DRIVER', { is: 'disk', then: Joi.required(), otherwise: Joi.optional().allow('') }),
  STORAGE_DOWNLOAD_TTL_SECONDS: Joi.number().integer().min(30).max(900).default(300),
  STORAGE_S3_BUCKET: Joi.string()
    .trim()
    .max(63)
    .when('STORAGE_DRIVER', { is: 's3', then: Joi.required(), otherwise: Joi.optional().allow('') }),
  STORAGE_S3_REGION: Joi.string().trim().max(40).default('ap-south-1'),
  STORAGE_S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .default(''),
  STORAGE_S3_FORCE_PATH_STYLE: Joi.boolean().truthy('true').falsy('false').default(false),
  STORAGE_S3_ACCESS_KEY_ID: Joi.string().trim().max(200).allow('').default(''),
  STORAGE_S3_SECRET_ACCESS_KEY: Joi.string().trim().max(200).allow('').default(''),

  // AI question generator (Claude API, plain HTTPS). Empty key: the generator answers 503 AI_NOT_CONFIGURED.
  ANTHROPIC_API_KEY: Joi.string().trim().max(300).allow('').default(''),
  ANTHROPIC_API_BASE_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .default('https://api.anthropic.com')
    .when('NODE_ENV', { is: 'production', then: Joi.string().uri({ scheme: ['https'] }) }),
  ANTHROPIC_MODEL: Joi.string().trim().max(100).default('claude-opus-5-5'),
  AI_REQUEST_TIMEOUT_MS: Joi.number().integer().min(10_000).max(900_000).default(300_000),
  AI_PDF_MAX_MB: Joi.number().integer().min(1).max(30).default(20),
  // Generations per institute per calendar month (question bank) and per student per day (practice).
  AI_BANK_MONTHLY_LIMIT: Joi.number().integer().min(0).max(100_000).default(200),
  AI_PRACTICE_DAILY_LIMIT: Joi.number().integer().min(0).max(1000).default(5),
  LOG_LEVEL: Joi.string().valid('debug', 'info', 'warn', 'error').default('info'),
})
  .unknown(true)
  .prefs({ abortEarly: false, convert: true });

const { error, value } = envSchema.validate(process.env);

if (error) {
  const details = error.details.map((d) => d.message).join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = Object.freeze({
  NODE_ENV: value.NODE_ENV,
  PORT: value.PORT,
  APP_NAME: value.APP_NAME,
  PUBLIC_BASE_URL: value.PUBLIC_BASE_URL,
  INSTITUTE_PORTAL_URL: value.INSTITUTE_PORTAL_URL ?? value.PUBLIC_BASE_URL,
  PLATFORM_BASE_DOMAIN: value.PLATFORM_BASE_DOMAIN,
  INSTITUTE_SITE_MODE: value.INSTITUTE_SITE_MODE,
  DATABASE_URL: value.DATABASE_URL,
  MIGRATION_DATABASE_URL: value.MIGRATION_DATABASE_URL,
  DEDICATED_MIGRATION_DATABASE_URL: value.DEDICATED_MIGRATION_DATABASE_URL,
  DEDICATED_MIGRATION_DATABASE_URL_2: value.DEDICATED_MIGRATION_DATABASE_URL_2,
  DEDICATED_MIGRATION_DATABASE_URL_3: value.DEDICATED_MIGRATION_DATABASE_URL_3,
  REDIS_ENABLED: value.REDIS_ENABLED,
  REDIS_URL: value.REDIS_URL,
  JWT_ACCESS_SECRET: value.JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET: value.JWT_REFRESH_SECRET,
  JWT_ACCESS_EXPIRES_IN: value.JWT_ACCESS_EXPIRES_IN,
  JWT_REFRESH_EXPIRES_IN: value.JWT_REFRESH_EXPIRES_IN,
  QR_SIGNING_SECRET: value.QR_SIGNING_SECRET,
  SECRETS_ENCRYPTION_KEYS: value.SECRETS_ENCRYPTION_KEYS,
  SECRETS_ACTIVE_KEY_ID: value.SECRETS_ACTIVE_KEY_ID,
  MFA_ISSUER: value.MFA_ISSUER,
  DEDICATED_DB_ALLOWED_HOSTS: value.DEDICATED_DB_ALLOWED_HOSTS.split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  DEDICATED_DB_ALLOWED_PORTS: value.DEDICATED_DB_ALLOWED_PORTS.split(',').map(Number),
  DEDICATED_DB_ALLOW_PRIVATE_NETWORKS: value.DEDICATED_DB_ALLOW_PRIVATE_NETWORKS,
  DEDICATED_POOL_MAX_POOLS: value.DEDICATED_POOL_MAX_POOLS,
  DEDICATED_POOL_MAX_CONNECTIONS: value.DEDICATED_POOL_MAX_CONNECTIONS,
  DEDICATED_POOL_IDLE_MS: value.DEDICATED_POOL_IDLE_MS,
  BCRYPT_ROUNDS: value.BCRYPT_ROUNDS,
  OTP_EXPIRY_SECONDS: value.OTP_EXPIRY_SECONDS,
  OTP_MAX_ATTEMPTS: value.OTP_MAX_ATTEMPTS,
  CORS_ORIGINS: value.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  RAZORPAY_KEY_ID: value.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: value.RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: value.RAZORPAY_WEBHOOK_SECRET,
  RAZORPAY_API_BASE_URL: value.RAZORPAY_API_BASE_URL,
  STORAGE_DRIVER: value.STORAGE_DRIVER,
  STORAGE_DISK_ROOT: value.STORAGE_DISK_ROOT,
  STORAGE_SIGNING_SECRET: value.STORAGE_SIGNING_SECRET,
  STORAGE_DOWNLOAD_TTL_SECONDS: value.STORAGE_DOWNLOAD_TTL_SECONDS,
  STORAGE_S3_BUCKET: value.STORAGE_S3_BUCKET,
  STORAGE_S3_REGION: value.STORAGE_S3_REGION,
  STORAGE_S3_ENDPOINT: value.STORAGE_S3_ENDPOINT,
  STORAGE_S3_FORCE_PATH_STYLE: value.STORAGE_S3_FORCE_PATH_STYLE,
  STORAGE_S3_ACCESS_KEY_ID: value.STORAGE_S3_ACCESS_KEY_ID,
  STORAGE_S3_SECRET_ACCESS_KEY: value.STORAGE_S3_SECRET_ACCESS_KEY,
  ANTHROPIC_API_KEY: value.ANTHROPIC_API_KEY,
  ANTHROPIC_API_BASE_URL: value.ANTHROPIC_API_BASE_URL.replace(/\/+$/, ''),
  ANTHROPIC_MODEL: value.ANTHROPIC_MODEL,
  AI_REQUEST_TIMEOUT_MS: value.AI_REQUEST_TIMEOUT_MS,
  AI_PDF_MAX_MB: value.AI_PDF_MAX_MB,
  AI_BANK_MONTHLY_LIMIT: value.AI_BANK_MONTHLY_LIMIT,
  AI_PRACTICE_DAILY_LIMIT: value.AI_PRACTICE_DAILY_LIMIT,
  LOG_LEVEL: value.LOG_LEVEL,
});
