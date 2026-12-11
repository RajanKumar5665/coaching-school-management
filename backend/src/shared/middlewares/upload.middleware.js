import crypto from 'node:crypto';

import multer from 'multer';

import { ERROR_CODES } from '../constants/app.constants.js';
import { AppError } from '../errors/app-error.js';
import { sniffFileType } from '../utils/file-sniff.util.js';

/**
 * Single-file multipart upload held in memory (files are small and go straight to object storage).
 * After multer, the real type is sniffed from the bytes and must be one of `allowed` (FILE_TYPES
 * entries). Sets req.upload = { buffer, size, sha256, contentType, extension, originalName }.
 */
export const singleUpload = ({ field = 'file', maxBytes, allowed }) => {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 10, parts: 12, fieldSize: 2000 },
  }).single(field);

  return (req, res, next) => {
    parser(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError(`The file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB.`, {
              statusCode: 413,
              code: ERROR_CODES.FILE_TOO_LARGE,
            }),
          );
        }
        return next(
          new AppError('The upload could not be read. Send one file in the "file" field.', {
            statusCode: 400,
            code: ERROR_CODES.VALIDATION_ERROR,
          }),
        );
      }
      if (!req.file?.buffer?.length) {
        return next(new AppError('Choose a file to upload.', { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR }));
      }
      const type = sniffFileType(req.file.buffer);
      if (!type || !allowed.includes(type)) {
        return next(
          new AppError(`Unsupported file type. Allowed: ${allowed.map((t) => t.extension).join(', ')}.`, {
            statusCode: 415,
            code: ERROR_CODES.UNSUPPORTED_FILE_TYPE,
          }),
        );
      }
      req.upload = {
        buffer: req.file.buffer,
        size: req.file.size,
        sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex'),
        contentType: type.contentType,
        extension: type.extension,
        originalName: String(req.file.originalname || '').slice(0, 200),
      };
      return next();
    });
  };
};
