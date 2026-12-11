import * as institution from '../../../../modules/institution/institution.service.js';
import { getSetupChecklist } from '../../../../modules/institution/onboarding.service.js';
import { respond } from './context.js';

export const getProfile = respond((ctx) => institution.getInstitutionProfile(ctx), {
  message: 'Institution profile retrieved.',
});
export const saveProfile = respond((ctx, req) => institution.saveInstitutionProfile(ctx, req.body), {
  message: 'Institution profile saved.',
});
export const uploadLogo = respond((ctx, req) => institution.uploadInstitutionLogo(ctx, req.upload), {
  status: 201,
  message: 'Logo uploaded.',
});
export const logo = respond((ctx) => institution.getInstitutionLogo(ctx), { message: 'Logo link created.' });

export const listSignatures = respond((ctx) => institution.listSignatures(ctx), {
  message: 'Signatures retrieved.',
});
export const uploadSignature = respond((ctx, req) => institution.uploadSignature(ctx, req.body, req.upload), {
  status: 201,
  message: 'Signature uploaded.',
});
export const updateSignature = respond(
  (ctx, req) => institution.updateSignature(ctx, req.params.signatureId, req.body),
  { message: 'Signature updated.' },
);
export const signatureFile = respond((ctx, req) => institution.getSignatureFile(ctx, req.params.signatureId), {
  message: 'Signature link created.',
});

export const listDocumentSettings = respond((ctx) => institution.listDocumentSettings(ctx), {
  message: 'Document settings retrieved.',
});
export const saveDocumentSettings = respond(
  (ctx, req) => institution.saveDocumentSettings(ctx, req.params.documentType, req.body),
  { message: 'Document settings saved.' },
);

export const setupChecklist = respond((ctx) => getSetupChecklist(ctx), { message: 'Setup checklist retrieved.' });
