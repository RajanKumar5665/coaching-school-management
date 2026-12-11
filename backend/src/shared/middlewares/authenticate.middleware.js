import jwt from 'jsonwebtoken';

import { env } from '../../config/env.js';
import { ERROR_CODES } from '../constants/app.constants.js';
import { AppError } from '../errors/app-error.js';

export const verifyAccessToken = (token, expectedAudience) => {
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      audience: expectedAudience,
      algorithms: ['HS256'],
    });
    return payload;
  } catch {
    throw new AppError('Invalid or expired access token.', {
      statusCode: 401,
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  }
};

/**
 * Factory creating a portal-specific authentication guard (`shared/` never imports modules).
 * @param {object} options
 * @param {string|string[]} options.audience
 * @param {(claims: object, req: object) => Promise<object>} options.loadActor
 */
export const createAuthenticateMiddleware =
  ({ audience, loadActor }) =>
  async (req, res, next) => {
    try {
      const header = req.headers.authorization || '';
      const [scheme, token] = header.split(' ');
      if (scheme !== 'Bearer' || !token) {
        throw new AppError('Authentication token is required.', {
          statusCode: 401,
          code: ERROR_CODES.UNAUTHENTICATED,
        });
      }

      const claims = verifyAccessToken(token, audience);
      req.auth = await loadActor(claims, req);
      return next();
    } catch (err) {
      return next(err);
    }
  };
