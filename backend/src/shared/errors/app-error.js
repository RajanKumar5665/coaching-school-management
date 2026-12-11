export class AppError extends Error {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {number} [options.statusCode=500]
   * @param {string} [options.code='INTERNAL_ERROR']
   * @param {unknown} [options.details]
   * @param {boolean} [options.isOperational=true]
   */
  constructor(message, { statusCode = 500, code = 'INTERNAL_ERROR', details = undefined, isOperational = true } = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = isOperational;
  }
}
