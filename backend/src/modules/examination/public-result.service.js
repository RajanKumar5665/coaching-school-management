import { queryOne } from '../../database/query.js';
import { withDetachedRoutedTransaction, withOperatorTransaction } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { examinationRepository as repo } from './examination.repository.js';

// Signed-out result checks. Every failure gives the same answer, so the endpoint does not reveal whether an
// institute, student or date of birth exists. Requests are rate limited per address and per student code.

const noMatch = () =>
  new AppError('No published result matches these details.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

/**
 * Institute code -> id, only for an active institute with the given module enabled (examinations by
 * default). Reads the central institutes table with the operator role (the anonymous caller has no
 * institute yet) and returns nothing beyond id, name and type. Also used by the public document check.
 */
export const findPublicInstitute = (code, moduleCode = 'examinations') =>
  withOperatorTransaction(
    () =>
      queryOne(
        `SELECT i.id, i.name, i.type
           FROM edu.institutes i
           JOIN edu.institute_module_entitlements m
             ON m.institute_id = i.id AND m.module_code = $2 AND m.state = 'ENABLED'
          WHERE i.code = upper($1) AND i.status = 'ACTIVE' AND i.deleted_at IS NULL`,
        [code, moduleCode],
      ),
    { actor: 'public:result-check', reason: 'Resolve an institute code for the public result check' },
  );

const publicResult = (r) => ({
  examName: r.examName,
  examType: r.examType,
  startsOn: r.startsOn,
  resultNote: r.resultNote,
  studentName: r.studentName,
  studentCode: r.studentCode,
  rollNumber: r.rollNumber,
  classLabel: r.classLabel,
  totalMarks: r.totalMarks,
  maxTotal: r.maxTotal,
  percentage: r.percentage,
  grade: r.grade,
  outcome: r.outcome,
  rank: r.rank,
  subjects: r.subjects.map(({ subject, maxMarks, passMarks, marks, absent, passed, grade }) => ({
    subject,
    maxMarks,
    passMarks,
    marks,
    absent,
    passed,
    grade,
  })),
  verificationCode: r.verificationCode,
  publishedAt: r.publishedAt,
});

/** Published results of one student, found by institute code, student code and date of birth. */
export const lookupResults = async ({ instituteCode, studentCode, dateOfBirth }) => {
  const institute = await findPublicInstitute(instituteCode);
  if (!institute) throw noMatch();
  const results = await withDetachedRoutedTransaction(institute.id, 'public:result-check', async () => {
    const student = await repo.studentByCodeAndBirth(institute.id, studentCode, dateOfBirth);
    return student ? repo.publishedResultsForStudent(institute.id, student.id) : [];
  });
  if (results.length === 0) throw noMatch();
  return { institute: { name: institute.name, type: institute.type }, results: results.map(publicResult) };
};

/** Confirms a marksheet: the verification code printed on it names one published (or superseded) result. */
export const verifyMarksheet = async ({ instituteCode, verificationCode }) => {
  const institute = await findPublicInstitute(instituteCode);
  if (!institute) throw noMatch();
  const result = await withDetachedRoutedTransaction(institute.id, 'public:result-check', () =>
    repo.resultByVerificationCode(institute.id, verificationCode.toUpperCase()),
  );
  if (!result) throw noMatch();
  return {
    institute: { name: institute.name, type: institute.type },
    valid: !result.supersededAt,
    ...result,
  };
};
