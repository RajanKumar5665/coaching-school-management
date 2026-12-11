import { ERROR_CODES } from '../constants/app.constants.js';
import { AppError } from '../errors/app-error.js';

const JOI_OPTIONS = Object.freeze({
  abortEarly: false,
  convert: true,
  stripUnknown: true,
});

export const validate = (schemas) => (req, res, next) => {
  const details = [];
  req.validated = req.validated || {};

  for (const segment of ['params', 'query', 'headers', 'body']) {
    const schema = schemas[segment];
    if (!schema) {
      continue;
    }

    const { error, value } = schema.validate(req[segment], JOI_OPTIONS);
    if (error) {
      for (const item of error.details) {
        details.push({
          location: segment,
          field: item.path.join('.'),
          message: item.message.replace(/"/g, ''),
        });
      }
      continue;
    }

    req.validated[segment] = value;
    if (segment === 'query') {
      Object.defineProperty(req, 'query', {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    } else if (segment !== 'headers') {
      req[segment] = value;
    }
  }

  if (details.length > 0) {
    return next(
      new AppError('Validation failed.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
        details,
      }),
    );
  }

  return next();
};
