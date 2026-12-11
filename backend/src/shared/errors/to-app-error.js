import { ERROR_CODES } from '../constants/app.constants.js';
import { AppError } from './app-error.js';

const SQLSTATE_MAP = Object.freeze({
  23505: {
    statusCode: 409,
    code: ERROR_CODES.DUPLICATE_RESOURCE,
    message: 'A record with the same unique identifier already exists.',
  },
  23503: {
    statusCode: 409,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Referenced resource does not exist or belongs to another institute.',
  },
  23514: {
    statusCode: 400,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Submitted data violates a database constraint.',
  },
  '22P02': {
    statusCode: 400,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Invalid identifier or value format.',
  },
  42501: {
    statusCode: 403,
    code: ERROR_CODES.FORBIDDEN,
    message: 'Database role is not permitted to perform this action.',
  },
  ED001: {
    statusCode: 409,
    code: ERROR_CODES.IMMUTABLE_RECORD,
    message: 'This record is immutable and cannot be modified or deleted.',
  },
  ED005: {
    statusCode: 403,
    code: ERROR_CODES.AUDIT_ACTOR_REQUIRED,
    message: 'An authenticated actor context is required for audited writes.',
  },
  ED010: {
    statusCode: 409,
    code: ERROR_CODES.DATABASE_VERIFICATION_FAILED,
    message: 'The database identity does not match the verified dedicated database.',
  },
  ED011: {
    statusCode: 409,
    code: ERROR_CODES.DATABASE_VERIFICATION_FAILED,
    message: 'The database is already attached to another institute.',
  },
  ED080: {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
    message: 'This record is frozen or its version is stale.',
  },
});

export const toAppError = (err) => {
  if (err instanceof AppError) {
    return err;
  }

  const mapped = err?.code ? SQLSTATE_MAP[err.code] : undefined;
  if (mapped) {
    return new AppError(mapped.message, {
      statusCode: mapped.statusCode,
      code: mapped.code,
      isOperational: true,
    });
  }

  return new AppError('An unexpected internal error occurred.', {
    statusCode: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    isOperational: false,
  });
};
