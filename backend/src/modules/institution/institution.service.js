import { withTenantContext } from '../../database/transaction.js';
import {
  buildStorageKey,
  createDownloadUrl,
  deleteObject,
  putObject,
} from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES, INSTITUTE_TYPES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { recordAudit } from '../audit/audit.service.js';
import { COACHING_ONLY_FIELDS, DOCUMENT_TYPES, SCHOOL_ONLY_FIELDS, documentTypesFor } from './institution.constants.js';
import { institutionRepository as repo } from './institution.repository.js';

const invalid = (message) => new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = (what) =>
  new AppError(`The ${what} changed since you loaded it. Reload and try again.`, {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const actorOf = (ctx) => `user:${ctx.userId}`;
const audit = (ctx, action, resourceType, resourceId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: actorOf(ctx),
    action,
    resourceType,
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

/** Stores bytes, runs fn in the tenant transaction, and removes the object again if fn does not commit. */
const withStoredObject = async (ctx, area, upload, fn) => {
  const key = buildStorageKey({ instituteId: ctx.instituteId, area, extension: upload.extension });
  let stored = false;
  try {
    return await withTenantContext(ctx, async () => {
      await putObject({ key, body: upload.buffer, contentType: upload.contentType });
      stored = true;
      return fn(key);
    });
  } catch (err) {
    if (stored) {
      await deleteObject(key).catch(() =>
        logger.warn('Could not remove an uncommitted institution file', { instituteId: ctx.instituteId, area }),
      );
    }
    throw err;
  }
};

// Profile ----------------------------------------------------------------------------------------

const emptyProfile = (type) => ({ profileType: type, version: null, hasLogo: false });
const present = (profile) => profile && { ...profile, hasLogo: Boolean(profile.logoContentType) };

/** Readable by every member (the portal shows the institute's details and logo). */
export const getInstitutionProfile = (ctx) =>
  withTenantContext(
    ctx,
    async () => present(await repo.findProfile(ctx.instituteId)) ?? emptyProfile(ctx.instituteType),
  );

/**
 * Full-form save. School and coaching institutes have different fields; a field of the other type is refused
 * rather than silently dropped. The first save creates the profile; later saves need the current version.
 */
export const saveInstitutionProfile = (ctx, { version, ...values }) => {
  const isSchool = ctx.instituteType === INSTITUTE_TYPES.SCHOOL;
  const foreign = (isSchool ? COACHING_ONLY_FIELDS : SCHOOL_ONLY_FIELDS).filter((k) => values[k] != null);
  if (foreign.length) {
    throw invalid(
      `These fields do not apply to a ${isSchool ? 'school' : 'coaching institute'}: ${foreign.join(', ')}.`,
    );
  }
  if (isSchool) {
    if (values.affiliationBoard === 'NONE' && (values.affiliationNumber || values.boardName)) {
      throw invalid('An unaffiliated school has no board name or affiliation number.');
    }
    if (['STATE_BOARD', 'OTHER'].includes(values.affiliationBoard) && !values.boardName) {
      throw invalid('Enter the board name for a state board or other affiliation.');
    }
  }
  return withTenantContext(ctx, async () => {
    const existing = await repo.findProfile(ctx.instituteId);
    let saved;
    if (!existing) {
      saved = await repo.insertProfile(ctx.instituteId, ctx.instituteType, values, actorOf(ctx));
      if (!saved) throw stale('profile');
    } else {
      if (version === undefined) throw invalid('version is required to change the profile.');
      saved = await repo.updateProfile(ctx.instituteId, version, values, actorOf(ctx));
      if (!saved) throw stale('profile');
    }
    const changed = Object.keys(values).filter((k) => (existing?.[k] ?? null) !== (values[k] ?? null));
    await audit(ctx, 'INSTITUTION_PROFILE_SAVED', 'institution_profile', saved.id, { fields: changed });
    return present(saved);
  });
};

/** Replaces the logo. The previous object stays in storage (audit trail); only the new key is referenced. */
export const uploadInstitutionLogo = (ctx, upload) =>
  withStoredObject(ctx, 'branding', upload, async (key) => {
    if (!(await repo.findProfile(ctx.instituteId))) {
      await repo.insertProfile(ctx.instituteId, ctx.instituteType, {}, actorOf(ctx));
    }
    const saved = await repo.setLogo(
      ctx.instituteId,
      { storageKey: key, contentType: upload.contentType },
      actorOf(ctx),
    );
    await audit(ctx, 'INSTITUTION_LOGO_UPLOADED', 'institution_profile', saved.id, { sizeBytes: upload.size });
    return present(saved);
  });

export const getInstitutionLogo = (ctx) =>
  withTenantContext(ctx, async () => {
    const profile = await repo.findProfile(ctx.instituteId, { includeHidden: true });
    if (!profile?.logoStorageKey) throw notFound('Logo');
    return createDownloadUrl({
      key: profile.logoStorageKey,
      contentType: profile.logoContentType,
      fileName: `logo.${profile.logoContentType.split('/')[1].replace('jpeg', 'jpg')}`,
    });
  });

// Signatures and stamps ---------------------------------------------------------------------------

const checkDocuments = (ctx, documents) => {
  const allowed = documentTypesFor(ctx.instituteType);
  const unknown = documents.filter((d) => !allowed.includes(d));
  if (unknown.length) throw invalid(`Not a document of this institute: ${unknown.join(', ')}.`);
  return documents;
};

export const listSignatures = (ctx) => withTenantContext(ctx, () => repo.listSignatures(ctx.instituteId));

export const uploadSignature = (ctx, fields, upload) => {
  const allowedDocuments = checkDocuments(ctx, [...new Set(fields.allowedDocuments.split(',').filter(Boolean))]);
  if (fields.kind === 'STAMP' && (fields.signerName || fields.designation)) {
    throw invalid('A stamp has no signer name or designation.');
  }
  return withStoredObject(ctx, 'signatures', upload, async (key) => {
    const asset = await repo.createSignature(ctx.instituteId, {
      kind: fields.kind,
      label: fields.label,
      signerName: fields.signerName,
      designation: fields.designation,
      storageKey: key,
      contentType: upload.contentType,
      sizeBytes: upload.size,
      sha256: upload.sha256,
      allowedDocuments,
      createdBy: actorOf(ctx),
    });
    await audit(ctx, 'SIGNATURE_ASSET_UPLOADED', 'signature_asset', asset.id, {
      kind: asset.kind,
      label: asset.label,
      allowedDocuments,
    });
    return asset;
  });
};

export const updateSignature = (ctx, id, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await repo.findSignature(ctx.instituteId, id);
    if (!current) throw notFound('Signature');
    if (changes.allowedDocuments) checkDocuments(ctx, changes.allowedDocuments);
    if (current.kind === 'STAMP' && (changes.signerName || changes.designation)) {
      throw invalid('A stamp has no signer name or designation.');
    }
    // A document's settings may only point at an active asset allowed on it: archiving the asset or
    // withdrawing a document it is in use on is refused until that document uses another one.
    const archiving = changes.status === 'ARCHIVED' && current.status === 'ACTIVE';
    if (archiving || changes.allowedDocuments) {
      const inUse = (await repo.documentsUsingSignature(ctx.instituteId, id)).filter(
        (code) => archiving || !changes.allowedDocuments.includes(code),
      );
      if (inUse.length) {
        const names = inUse.map((code) => DOCUMENT_TYPES[code].name.toLowerCase()).join(', ');
        throw new AppError(`"${current.label}" is in use on: ${names}. Choose another one in those settings first.`, {
          statusCode: 409,
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
        });
      }
    }
    const saved = await repo.updateSignature(ctx.instituteId, id, version, changes);
    if (!saved) throw stale('signature');
    await audit(ctx, 'SIGNATURE_ASSET_UPDATED', 'signature_asset', id, { fields: Object.keys(changes) });
    return saved;
  });

export const getSignatureFile = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const asset = await repo.findSignature(ctx.instituteId, id, { includeHidden: true });
    if (!asset) throw notFound('Signature');
    return createDownloadUrl({
      key: asset.storageKey,
      contentType: asset.contentType,
      fileName: `${asset.kind.toLowerCase()}.${asset.contentType.split('/')[1].replace('jpeg', 'jpg')}`,
    });
  });

// Document settings ------------------------------------------------------------------------------

const defaultsFor = (code) => ({
  numberPrefix: DOCUMENT_TYPES[code].prefix,
  numberPadding: 4,
  includeYear: true,
  resetYearly: true,
  templateKey: DOCUMENT_TYPES[code].templates[0],
  showLogo: true,
  footerText: null,
  signatureId: null,
  stampId: null,
  signaturePosition: 'RIGHT',
});

/** A number of a series, e.g. TC/2026/0001 (value 1). */
export const formatDocumentNumber = ({ numberPrefix, includeYear, numberPadding }, year, value) =>
  [numberPrefix, includeYear ? String(year) : null, String(value).padStart(numberPadding, '0')]
    .filter(Boolean)
    .join('/');

/** What the first number of a series looks like, e.g. TC/2026/0001. */
export const previewNumber = (settings, year = new Date().getFullYear()) => formatDocumentNumber(settings, year, 1);

/**
 * Saved settings of one document type, or the defaults. Call inside a tenant transaction. Used by the
 * documents module to number and print documents.
 */
export const documentSettingsFor = async (instituteId, documentType) =>
  (await repo.findDocumentSettings(instituteId, documentType)) ?? {
    ...defaultsFor(documentType),
    documentType,
    version: null,
  };

/** The institution profile with the logo's storage key (server-side use only), or null. */
export const profileWithLogoKey = (instituteId) => repo.findProfile(instituteId, { includeHidden: true });

/** A signature or stamp with its storage key (server-side use only), or null. */
export const signatureWithKey = (instituteId, id) => repo.findSignature(instituteId, id, { includeHidden: true });

/** Every document type of this institute, with its saved settings or the defaults (`saved: false`). */
export const listDocumentSettings = (ctx) =>
  withTenantContext(ctx, async () => {
    const saved = new Map((await repo.listDocumentSettings(ctx.instituteId)).map((s) => [s.documentType, s]));
    return documentTypesFor(ctx.instituteType).map((code) => {
      const settings = saved.get(code) ?? { ...defaultsFor(code), documentType: code, version: null };
      return {
        ...settings,
        name: DOCUMENT_TYPES[code].name,
        templates: DOCUMENT_TYPES[code].templates,
        saved: saved.has(code),
        preview: previewNumber(settings),
      };
    });
  });

const checkAsset = async (ctx, id, kind, documentType) => {
  if (!id) return;
  const asset = await repo.findSignature(ctx.instituteId, id);
  if (!asset || asset.status !== 'ACTIVE' || asset.kind !== kind) {
    throw invalid(`Choose an active ${kind === 'STAMP' ? 'stamp' : 'signature'}.`);
  }
  if (!asset.allowedDocuments.includes(documentType)) {
    throw invalid(`"${asset.label}" is not allowed on ${DOCUMENT_TYPES[documentType].name.toLowerCase()}s.`);
  }
};

export const saveDocumentSettings = (ctx, documentType, { version, ...values }) => {
  if (!documentTypesFor(ctx.instituteType).includes(documentType)) {
    throw invalid('This document type does not apply to your institute.');
  }
  if (!DOCUMENT_TYPES[documentType].templates.includes(values.templateKey)) {
    throw invalid(`Unknown template for ${DOCUMENT_TYPES[documentType].name.toLowerCase()}.`);
  }
  return withTenantContext(ctx, async () => {
    await checkAsset(ctx, values.signatureId, 'SIGNATURE', documentType);
    await checkAsset(ctx, values.stampId, 'STAMP', documentType);
    const existing = await repo.findDocumentSettings(ctx.instituteId, documentType);
    let saved;
    if (!existing) {
      saved = await repo.insertDocumentSettings(ctx.instituteId, documentType, values, actorOf(ctx));
    } else {
      if (version === undefined) throw invalid('version is required to change these settings.');
      saved = await repo.updateDocumentSettings(ctx.instituteId, documentType, version, values, actorOf(ctx));
    }
    if (!saved) throw stale('document settings');
    await audit(ctx, 'DOCUMENT_SETTINGS_SAVED', 'document_settings', saved.id, { documentType });
    return {
      ...saved,
      name: DOCUMENT_TYPES[documentType].name,
      templates: DOCUMENT_TYPES[documentType].templates,
      saved: true,
      preview: previewNumber(saved),
    };
  });
};
