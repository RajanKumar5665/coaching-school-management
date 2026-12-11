import * as documents from '../../../../modules/document/document.service.js';
import { respond, sendPdf, tenantCtx } from './context.js';

const id = (req) => req.params.documentId;

export const types = respond((ctx) => documents.listCertificateTypes(ctx), { message: 'Certificate types.' });
export const counts = respond((ctx) => documents.documentCounts(ctx), { message: 'Document counts.' });
export const list = respond((ctx, req) => documents.listDocuments(ctx, req.query), {
  message: 'Documents retrieved.',
});
export const get = respond((ctx, req) => documents.getDocument(ctx, id(req)), { message: 'Document retrieved.' });
export const create = respond((ctx, req) => documents.createDocument(ctx, req.body), {
  status: 201,
  message: 'Document created.',
});
export const update = respond((ctx, req) => documents.updateDocument(ctx, id(req), req.body), {
  message: 'Document updated.',
});
export const submit = respond((ctx, req) => documents.submitDocument(ctx, id(req), req.body), {
  message: 'Sent for approval.',
});
export const recall = respond((ctx, req) => documents.recallDocument(ctx, id(req), req.body), {
  message: 'Recalled to draft.',
});
export const approve = respond((ctx, req) => documents.approveDocument(ctx, id(req), req.body), {
  message: 'Document approved and issued.',
});
export const reject = respond((ctx, req) => documents.rejectDocument(ctx, id(req), req.body), {
  message: 'Document rejected.',
});
export const cancel = respond((ctx, req) => documents.cancelDocument(ctx, id(req), req.body), {
  message: 'Document cancelled.',
});

export const pdf = async (req, res) => sendPdf(res, await documents.documentPdf(tenantCtx(req), id(req)));
export const marksheets = async (req, res) =>
  sendPdf(res, await documents.marksheetPdf(tenantCtx(req), req.params.examId, req.query));
