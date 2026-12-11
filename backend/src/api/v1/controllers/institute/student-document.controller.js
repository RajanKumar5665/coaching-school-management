import * as documents from '../../../../modules/student/student-document.service.js';
import { respond } from './context.js';

export const upload = respond(
  (ctx, req) => documents.uploadStudentDocument(ctx, req.params.studentId, req.body, req.upload),
  { status: 201, message: 'Document uploaded.' },
);
export const list = respond((ctx, req) => documents.listStudentDocuments(ctx, req.params.studentId), {
  message: 'Documents retrieved.',
});
export const download = respond(
  (ctx, req) => documents.getStudentDocumentDownload(ctx, req.params.studentId, req.params.documentId),
  { message: 'Download link created.' },
);
export const photo = respond((ctx, req) => documents.getStudentPhotoDownload(ctx, req.params.studentId), {
  message: 'Photo link created.',
});
export const archive = respond(
  (ctx, req) => documents.archiveStudentDocument(ctx, req.params.studentId, req.params.documentId, req.body),
  { message: 'Document removed.' },
);
