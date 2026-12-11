import cors from 'cors';
import express from 'express';

import v1Routes from './src/api/v1/routes/index.js';
import { env } from './src/config/env.js';
import { configureSecretDecryptor } from './src/database/database-manager.js';
import { decryptSecret } from './src/integrations/keys/key-provider.integration.js';
import { ERROR_CODES } from './src/shared/constants/app.constants.js';
import { AppError } from './src/shared/errors/app-error.js';
import { errorHandler, notFoundHandler } from './src/shared/middlewares/error-handler.middleware.js';
import { authIpRateLimiter, globalRateLimiter } from './src/shared/middlewares/rate-limit.middleware.js';
import { noCacheHeaders, securityHeaders } from './src/shared/middlewares/security-headers.middleware.js';

// Composition root: the routing layer decrypts dedicated URLs through the key-provider adapter.
configureSecretDecryptor(decryptSecret);

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(securityHeaders);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || env.CORS_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(
        new AppError('Origin is not allowed by CORS policy.', {
          statusCode: 403,
          code: ERROR_CODES.FORBIDDEN,
        }),
      );
    },
    credentials: true,
  }),
);

// Coarse per-IP limits run before any body parsing (IMPLEMENTATION_PLAN §2.2); account-keyed
// limiters run later, after Joi has validated the key they bucket on.
app.use('/api/v1', globalRateLimiter);
app.use(['/api/v1/auth', '/api/v1/operator/auth'], authIpRateLimiter);

// Provider webhooks need the exact raw bytes for HMAC verification, so they are parsed before express.json.
app.use('/api/v1/webhooks', express.raw({ type: 'application/json', limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

app.use('/api/v1', noCacheHeaders, v1Routes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
