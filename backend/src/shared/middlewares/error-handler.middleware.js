import { ERROR_CODES } from '../constants/app.constants.js';
import { AppError } from '../errors/app-error.js';
import { toAppError } from '../errors/to-app-error.js';
import { sendError } from '../http/response.js';
import { logger } from '../logger/logger.js';

export const notFoundHandler = (req, res, next) => {
  next(
    new AppError('Requested endpoint was not found.', {
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    }),
  );
};

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err?.type === 'entity.too.large') {
    return sendError(res, {
      statusCode: 413,
      message: 'Request payload exceeds maximum allowed size.',
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }

  // Body-parser rejections are client errors, not server faults.
  if (
    err?.type === 'entity.parse.failed' ||
    err?.type === 'encoding.unsupported' ||
    err?.type === 'charset.unsupported'
  ) {
    return sendError(res, {
      statusCode: 400,
      message: 'Request body is not valid JSON.',
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }

  const appErr = toAppError(err);

  if (!appErr.isOperational) {
    logger.error('Unhandled non-operational error', {
      path: req.originalUrl,
      method: req.method,
      error: err,
    });
  } else if (appErr.statusCode >= 500) {
    logger.error('Operational server error', {
      path: req.originalUrl,
      method: req.method,
      code: appErr.code,
      error: appErr,
    });
  }

  return sendError(res, {
    statusCode: appErr.statusCode,
    message: appErr.message,
    code: appErr.code,
    details: appErr.details,
  });
};
