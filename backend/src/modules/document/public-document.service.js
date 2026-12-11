import { withDetachedRoutedTransaction } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { findPublicInstitute } from '../examination/public-result.service.js';
import { DOCUMENT_TYPES } from '../institution/institution.constants.js';
import { documentRepository as repo } from './document.repository.js';

// Signed-out check of an issued certificate by the verification code printed on it. Same answer for every
// failure; rate limited like the public result check. Shows only what is printed on the certificate's face.

const noMatch = () =>
  new AppError('No issued document matches this code.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

export const verifyDocument = async ({ instituteCode, verificationCode }) => {
  const institute = await findPublicInstitute(instituteCode, 'documents');
  if (!institute) throw noMatch();
  const doc = await withDetachedRoutedTransaction(institute.id, 'public:document-check', () =>
    repo.byVerificationCode(institute.id, verificationCode.toUpperCase()),
  );
  if (!doc) throw noMatch();
  const { student } = doc.snapshot;
  return {
    institute: { name: institute.name, type: institute.type },
    valid: doc.status === 'ISSUED',
    status: doc.status,
    documentType: doc.documentType,
    documentName: DOCUMENT_TYPES[doc.documentType].name,
    documentNumber: doc.documentNumber,
    issuedAt: doc.issuedAt,
    cancelledAt: doc.cancelledAt,
    studentName: student.fullName,
    studentCode: student.studentCode,
    classLabel: student.classLabel,
  };
};
