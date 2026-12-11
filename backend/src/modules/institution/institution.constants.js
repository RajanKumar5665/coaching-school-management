import { INSTITUTE_TYPES } from '../../shared/constants/app.constants.js';

export const AFFILIATION_BOARDS = Object.freeze(['CBSE', 'ICSE', 'STATE_BOARD', 'OTHER', 'NONE']);

// Fields that exist only for one institute type (also enforced by CHECK constraints in tenant/0010).
export const SCHOOL_ONLY_FIELDS = Object.freeze([
  'affiliationBoard',
  'boardName',
  'affiliationNumber',
  'recognitionNumber',
  'udiseCode',
  'principalName',
  'managementName',
]);
export const COACHING_ONLY_FIELDS = Object.freeze(['directorName']);

/**
 * Documents an institute can configure, by type, with the templates each offers. The documents module
 * (Phase 8) numbers and prints them with these settings; fee receipts are numbered by the fees module.
 */
export const DOCUMENT_TYPES = Object.freeze({
  MARKSHEET: {
    name: 'Marksheet',
    for: [INSTITUTE_TYPES.SCHOOL, INSTITUTE_TYPES.COACHING],
    templates: ['classic', 'modern'],
    prefix: 'MS',
  },
  TRANSFER_CERTIFICATE: {
    name: 'Transfer certificate',
    for: [INSTITUTE_TYPES.SCHOOL],
    templates: ['classic', 'state-format'],
    prefix: 'TC',
  },
  BONAFIDE_CERTIFICATE: {
    name: 'Bonafide certificate',
    for: [INSTITUTE_TYPES.SCHOOL],
    templates: ['classic', 'modern'],
    prefix: 'BC',
  },
  CHARACTER_CERTIFICATE: {
    name: 'Character certificate',
    for: [INSTITUTE_TYPES.SCHOOL],
    templates: ['classic', 'modern'],
    prefix: 'CC',
  },
  COURSE_COMPLETION_CERTIFICATE: {
    name: 'Course completion certificate',
    for: [INSTITUTE_TYPES.COACHING],
    templates: ['classic', 'modern'],
    prefix: 'CERT',
  },
  ID_CARD: {
    name: 'ID card',
    for: [INSTITUTE_TYPES.SCHOOL, INSTITUTE_TYPES.COACHING],
    templates: ['portrait', 'landscape'],
    prefix: 'ID',
  },
});

export const documentTypesFor = (instituteType) =>
  Object.keys(DOCUMENT_TYPES).filter((code) => DOCUMENT_TYPES[code].for.includes(instituteType));

export const SIGNATURE_KINDS = Object.freeze(['SIGNATURE', 'STAMP']);
export const SIGNATURE_MAX_BYTES = 1024 * 1024;
export const LOGO_MAX_BYTES = 1024 * 1024;
