import rateLimit from 'express-rate-limit';

import { ERROR_CODES } from '../constants/app.constants.js';
import { sendError } from '../http/response.js';

const createHandler = (message) => (req, res) =>
  sendError(res, {
    statusCode: 429,
    message,
    code: ERROR_CODES.RATE_LIMITED,
  });

export const globalRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: createHandler('Too many requests. Please try again later.'),
});

// Coarse per-IP ceiling for credential endpoints, applied before the body is parsed.
export const authIpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  handler: createHandler('Too many authentication requests from this address. Please try again later.'),
});

export const createAuthRateLimiter = ({ max = 10, windowMs = 15 * 60 * 1000, keyExtractor } = {}) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const accountKey = keyExtractor
        ? String(keyExtractor(req) ?? '')
            .trim()
            .toLowerCase()
            .slice(0, 254)
        : '';
      return `${req.ip}:${accountKey || 'anon'}`;
    },
    handler: createHandler('Too many authentication attempts. Please try again later.'),
  });

// Signed-out lookups (public result check): per address, optionally narrowed by a key from the request.
export const createPublicLookupLimiter = ({ max, windowMs = 15 * 60 * 1000, keyExtractor } = {}) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) =>
      `${req.ip}:${
        keyExtractor
          ? String(keyExtractor(req) ?? '')
              .trim()
              .toLowerCase()
              .slice(0, 120)
          : 'all'
      }`,
    handler: createHandler('Too many result checks. Please try again later.'),
  });
