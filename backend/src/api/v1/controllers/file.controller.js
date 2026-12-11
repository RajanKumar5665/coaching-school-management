import {
  contentDisposition,
  getObject,
  verifyDiskDownloadToken,
} from '../../../integrations/storage/storage.integration.js';
import { ERROR_CODES } from '../../../shared/constants/app.constants.js';
import { AppError } from '../../../shared/errors/app-error.js';

const INLINE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Disk-driver downloads only (S3 hands out presigned URLs instead). The signed, short-lived token is the
 * authorisation: it was issued by an endpoint that already checked tenant, permission and visibility.
 */
export const download = async (req, res) => {
  const grant = verifyDiskDownloadToken(req.params.token);
  if (!grant) {
    throw new AppError('This download link is invalid or has expired.', {
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  }
  const body = await getObject(grant.key);
  res.setHeader('Content-Type', grant.contentType);
  res.setHeader('Content-Length', body.length);
  res.setHeader(
    'Content-Disposition',
    contentDisposition(grant.fileName, INLINE_TYPES.has(grant.contentType) ? 'inline' : 'attachment'),
  );
  // Never render as a document with script: sandbox anything the browser opens directly.
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
  res.status(200).end(body);
};
