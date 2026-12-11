import { withTenantContext } from '../../database/transaction.js';
import {
  buildStorageKey,
  createDownloadUrl,
  deleteObject,
  putObject,
} from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { recordAudit } from '../audit/audit.service.js';
import { studentDocumentRepository } from './student-document.repository.js';
import { findVisibleStudent, requireStudent } from './student.service.js';

export const STUDENT_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

const notFound = () => new AppError('Document not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

const audit = (ctx, action, studentId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'student',
    resourceId: studentId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const fileNameFor = (doc, studentCode) =>
  `${studentCode || 'student'}-${doc.documentType.toLowerCase()}.${doc.contentType.split('/')[1].replace('jpeg', 'jpg')}`;

/**
 * Stores the bytes first, then the metadata row in the tenant transaction. If the transaction does not
 * commit, the stored object is removed again (best effort) so storage holds no orphan with student data.
 * A new PHOTO archives the previous live photo in the same transaction (one live photo per student).
 */
export const uploadStudentDocument = async (ctx, studentId, { documentType, title }, upload) => {
  if (documentType === 'PHOTO' && !upload.contentType.startsWith('image/')) {
    throw new AppError('A student photo must be a JPEG, PNG or WebP image.', {
      statusCode: 415,
      code: ERROR_CODES.UNSUPPORTED_FILE_TYPE,
    });
  }
  const storageKey = buildStorageKey({
    instituteId: ctx.instituteId,
    area: 'student-documents',
    extension: upload.extension,
  });
  let stored = false;
  try {
    return await withTenantContext(ctx, async () => {
      await requireStudent(ctx, studentId);
      let replaced = null;
      if (documentType === 'PHOTO') {
        replaced = await studentDocumentRepository.findLivePhoto(ctx.instituteId, studentId);
        if (replaced) await studentDocumentRepository.archive(ctx.instituteId, replaced.id);
      }
      await putObject({ key: storageKey, body: upload.buffer, contentType: upload.contentType });
      stored = true;
      const doc = await studentDocumentRepository.create(ctx.instituteId, {
        studentId,
        documentType,
        title: title || (documentType === 'PHOTO' ? 'Photo' : upload.originalName || documentType),
        storageKey,
        contentType: upload.contentType,
        sizeBytes: upload.size,
        sha256: upload.sha256,
        uploadedBy: ctx.memberId,
      });
      await audit(ctx, 'STUDENT_DOCUMENT_UPLOADED', studentId, {
        documentId: doc.id,
        documentType,
        sizeBytes: upload.size,
        replacedDocumentId: replaced?.id ?? null,
      });
      return doc;
    });
  } catch (err) {
    if (stored) {
      await deleteObject(storageKey).catch(() =>
        logger.warn('Could not remove an uncommitted student document object', { instituteId: ctx.instituteId }),
      );
    }
    throw err;
  }
};

export const listStudentDocuments = async (ctx, studentId) =>
  withTenantContext(ctx, async () => {
    await findVisibleStudent(ctx, studentId);
    return studentDocumentRepository.listForStudent(ctx.instituteId, studentId);
  });

const downloadFor = async (ctx, studentId, findDoc) =>
  withTenantContext(ctx, async () => {
    const student = await findVisibleStudent(ctx, studentId);
    const doc = await findDoc();
    if (!doc) throw notFound();
    const link = await createDownloadUrl({
      key: doc.storageKey,
      contentType: doc.contentType,
      fileName: fileNameFor(doc, student.studentCode),
    });
    return { documentId: doc.id, contentType: doc.contentType, ...link };
  });

export const getStudentDocumentDownload = (ctx, studentId, documentId) =>
  downloadFor(ctx, studentId, () => studentDocumentRepository.findLive(ctx.instituteId, studentId, documentId));

export const getStudentPhotoDownload = (ctx, studentId) =>
  downloadFor(ctx, studentId, () => studentDocumentRepository.findLivePhoto(ctx.instituteId, studentId));

/** Soft delete; the object stays in storage so the record can be restored or audited. */
export const archiveStudentDocument = async (ctx, studentId, documentId, { version }) =>
  withTenantContext(ctx, async () => {
    await requireStudent(ctx, studentId);
    const doc = await studentDocumentRepository.findLive(ctx.instituteId, studentId, documentId);
    if (!doc) throw notFound();
    const archived = await studentDocumentRepository.archive(ctx.instituteId, documentId, version);
    if (!archived) {
      throw new AppError('Document was modified concurrently. Reload and try again.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    await audit(ctx, 'STUDENT_DOCUMENT_ARCHIVED', studentId, { documentId, documentType: doc.documentType });
    return { id: documentId, archived: true };
  });
