/** Certificates that go through the approval workflow (tenant/0017 issued_documents). */
export const CERTIFICATE_TYPES = Object.freeze([
  'TRANSFER_CERTIFICATE',
  'BONAFIDE_CERTIFICATE',
  'CHARACTER_CERTIFICATE',
  'COURSE_COMPLETION_CERTIFICATE',
]);

export const DOCUMENT_STATUSES = Object.freeze(['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'ISSUED', 'CANCELLED']);

export const DOCUMENT_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  REJECTED: 'REJECTED',
  ISSUED: 'ISSUED',
  CANCELLED: 'CANCELLED',
});
