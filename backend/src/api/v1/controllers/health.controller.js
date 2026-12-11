import { env } from '../../../config/env.js';
import { sendSuccess } from '../../../shared/http/response.js';

export const getHealth = (req, res) =>
  sendSuccess(res, {
    message: 'Service healthy',
    data: {
      status: 'healthy',
      environment: env.NODE_ENV,
      timestamp: new Date().toISOString(),
    },
  });
