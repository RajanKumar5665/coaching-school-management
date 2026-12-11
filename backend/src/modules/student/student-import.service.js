import { withDetachedRoutedTransaction, withTenantContext } from '../../database/transaction.js';
import { buildStorageKey, deleteObject, getObject, putObject } from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES, PLAN_LIMIT_METRICS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { FILE_TYPES } from '../../shared/utils/file-sniff.util.js';
import { excelSerialToIsoDate, readCsv, readXlsx, SpreadsheetError } from '../../shared/utils/spreadsheet.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { checkPlanLimit } from '../subscription/subscription.service.js';
import { studentImportRepository } from './student-import.repository.js';
import { createStudentRecord } from './student.service.js';
import { createStudentSchema } from './student.validation.js';

/**
 * Bulk student import (SRS: "Excel import"). The file goes to private storage and a job row is queued;
 * processing happens in the API process right away and, as a fallback, in `npm run imports:process`
 * (database job table; BullMQ replaces it when Redis is enabled). An import is all-or-nothing: every
 * row is validated first, and students are created in one tenant transaction only when all rows pass.
 */

export const IMPORT_MAX_ROWS = 1000;
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REPORTED_ERRORS = 100;

// Header (lower-case letters and digits only) -> field. Several spellings are accepted.
const HEADERS = Object.freeze({
  fullname: 'fullName',
  name: 'fullName',
  studentname: 'fullName',
  gender: 'gender',
  dateofbirth: 'dateOfBirth',
  dob: 'dateOfBirth',
  email: 'email',
  phone: 'phone',
  mobile: 'phone',
  address: 'address',
  admissiondate: 'admissionDate',
  session: 'session',
  academicsession: 'session',
  class: 'standard',
  standard: 'standard',
  section: 'section',
  course: 'course',
  batch: 'batch',
  rollnumber: 'rollNumber',
  rollno: 'rollNumber',
  parentname: 'parentName',
  parentrelation: 'parentRelation',
  relation: 'parentRelation',
  parentphone: 'parentPhone',
  parentmobile: 'parentPhone',
  parentemail: 'parentEmail',
});

export const IMPORT_TEMPLATE_COLUMNS = Object.freeze([
  'Full name',
  'Gender',
  'Date of birth',
  'Phone',
  'Email',
  'Address',
  'Admission date',
  'Session',
  'Class',
  'Section',
  'Course',
  'Batch',
  'Roll number',
  'Parent name',
  'Parent relation',
  'Parent phone',
  'Parent email',
]);

const notFound = () => new AppError('Import not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

const auditImport = (ctx, action, jobId, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'student_import',
    resourceId: jobId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

// Template --------------------------------------------------------------------

const csvCell = (value) => {
  const text = String(value ?? '');
  // Leading = + - @ would be read as a formula by spreadsheet apps (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const buildImportTemplateCsv = (isSchool) => {
  const example = [
    'Fictional Student',
    'FEMALE',
    '2014-06-15',
    '9876500000',
    '',
    'Fictional Street',
    '2026-04-01',
    '',
    isSchool ? 'Class 8' : '',
    isSchool ? 'A' : '',
    isSchool ? '' : 'Foundation',
    isSchool ? '' : 'Morning',
    '1',
    'Fictional Parent',
    'MOTHER',
    '9876500001',
    '',
  ];
  return `\uFEFF${[IMPORT_TEMPLATE_COLUMNS, example].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
};

// Upload and status -------------------------------------------------------------

export const createImportJob = async (ctx, upload) => {
  if (upload.contentType !== FILE_TYPES.XLSX.contentType && upload.contentType !== FILE_TYPES.CSV.contentType) {
    throw new AppError('Upload an .xlsx or .csv file.', { statusCode: 415, code: ERROR_CODES.UNSUPPORTED_FILE_TYPE });
  }
  const storageKey = buildStorageKey({
    instituteId: ctx.instituteId,
    area: 'student-imports',
    extension: upload.extension,
  });
  await putObject({ key: storageKey, body: upload.buffer, contentType: upload.contentType });
  let job;
  try {
    job = await withTenantContext(ctx, async () => {
      const created = await studentImportRepository.create(ctx.instituteId, {
        fileName: (upload.originalName || `students.${upload.extension}`).slice(0, 200),
        storageKey,
        createdBy: ctx.memberId,
      });
      await auditImport(ctx, 'STUDENT_IMPORT_QUEUED', created.id, { sizeBytes: upload.size });
      return created;
    });
  } catch (err) {
    await deleteObject(storageKey).catch(() => {});
    throw err;
  }
  // Process right away; the worker script picks it up if this process stops first.
  setImmediate(() => {
    processImportJob(ctx.instituteId, job.id).catch((err) =>
      logger.warn('Student import will be retried by the worker', { jobId: job.id, reason: err?.code || err?.name }),
    );
  });
  return job;
};

export const listImportJobs = (ctx) =>
  withTenantContext(ctx, () => studentImportRepository.listRecent(ctx.instituteId));

export const getImportJob = (ctx, jobId) =>
  withTenantContext(ctx, async () => {
    const job = await studentImportRepository.findById(ctx.instituteId, jobId);
    if (!job) throw notFound();
    return job;
  });

// Row mapping -------------------------------------------------------------------

const normalizeHeader = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const key = (text) => text.trim().toLowerCase().replace(/\s+/g, ' ');

const toIsoDate = (cell) => {
  if (!cell?.text) return undefined;
  if (Number.isFinite(cell.number)) return excelSerialToIsoDate(cell.number) ?? cell.text;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(cell.text);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return cell.text;
};

const indexByName = (rows) => new Map(rows.map((r) => [key(r.name), r]));

/** Builds lookups from live academic names (sections and batches are unique within their parent). */
const buildResolver = (names) => {
  const sessions = indexByName(names.sessions);
  const standards = indexByName(names.standards);
  const courses = indexByName(names.courses);
  const sections = new Map(names.sections.map((s) => [`${s.standard_id}|${key(s.name)}`, s]));
  const batches = new Map(names.batches.map((b) => [`${b.course_id}|${key(b.name)}`, b]));
  const current = names.sessions.find((s) => s.is_current);
  return { sessions, standards, courses, sections, batches, current };
};

const mapRow = (values, resolver) => {
  const problems = [];
  const text = (field) => values[field]?.text || undefined;
  const payload = {
    fullName: text('fullName'),
    gender: text('gender')?.toUpperCase(),
    dateOfBirth: toIsoDate(values.dateOfBirth),
    email: text('email'),
    phone: text('phone')
      ?.replace(/[\s-]/g, '')
      .replace(/^(\+91|0)(?=[6-9]\d{9}$)/, ''),
    address: text('address'),
    admissionDate: toIsoDate(values.admissionDate),
    rollNumber: text('rollNumber'),
  };

  const sessionName = text('session');
  if (sessionName) {
    const session = resolver.sessions.get(key(sessionName));
    if (session) payload.academicSessionId = session.id;
    else problems.push(`Session "${sessionName}" does not exist.`);
  }
  const standardName = text('standard');
  if (standardName) {
    const standard = resolver.standards.get(key(standardName));
    if (!standard) problems.push(`Class "${standardName}" does not exist.`);
    else {
      payload.standardId = standard.id;
      const sectionName = text('section');
      if (sectionName) {
        const section = resolver.sections.get(`${standard.id}|${key(sectionName)}`);
        if (section) payload.sectionId = section.id;
        else problems.push(`Section "${sectionName}" does not exist in ${standard.name}.`);
      }
    }
  } else if (text('section')) problems.push('Section needs a class.');
  const courseName = text('course');
  if (courseName) {
    const course = resolver.courses.get(key(courseName));
    if (!course) problems.push(`Course "${courseName}" does not exist.`);
    else {
      payload.courseId = course.id;
      const batchName = text('batch');
      if (batchName) {
        const batch = resolver.batches.get(`${course.id}|${key(batchName)}`);
        if (batch) payload.batchId = batch.id;
        else problems.push(`Batch "${batchName}" does not exist in ${course.name}.`);
      }
    }
  } else if (text('batch')) problems.push('Batch needs a course.');
  if (!payload.academicSessionId && (payload.standardId || payload.courseId) && resolver.current) {
    payload.academicSessionId = resolver.current.id;
  }

  if (text('parentName') || text('parentPhone') || text('parentEmail')) {
    payload.parents = [
      {
        fullName: text('parentName'),
        relation: text('parentRelation')?.toUpperCase() ?? 'GUARDIAN',
        phone: text('parentPhone')
          ?.replace(/[\s-]/g, '')
          .replace(/^(\+91|0)(?=[6-9]\d{9}$)/, ''),
        email: text('parentEmail'),
        isPrimary: true,
      },
    ];
  }

  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
  const { value, error } = createStudentSchema.validate(clean, { abortEarly: false, convert: true });
  if (error) problems.push(...error.details.map((d) => d.message.replace(/"/g, '')));
  return { value, problems };
};

/** Parses and validates every row. Returns { students, errors, totalRows }. */
export const parseImportFile = (buffer, contentType, resolver) => {
  const rows =
    contentType === FILE_TYPES.XLSX.contentType
      ? readXlsx(buffer, { maxRows: IMPORT_MAX_ROWS })
      : readCsv(buffer, { maxRows: IMPORT_MAX_ROWS });
  const headerRowIndex = rows.findIndex((r) => r.some((c) => c?.text));
  if (headerRowIndex < 0) return { students: [], errors: [{ row: null, message: 'The file is empty.' }], totalRows: 0 };

  const columns = rows[headerRowIndex].map((c) => HEADERS[normalizeHeader(c?.text ?? '')] ?? null);
  if (!columns.includes('fullName')) {
    return {
      students: [],
      errors: [
        { row: headerRowIndex + 1, message: 'The first row must contain the column headings, including "Full name".' },
      ],
      totalRows: 0,
    };
  }

  const students = [];
  const errors = [];
  let totalRows = 0;
  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    if (!row.some((c) => c?.text)) continue;
    totalRows += 1;
    if (totalRows > IMPORT_MAX_ROWS) {
      errors.push({ row: null, message: `The file has more than ${IMPORT_MAX_ROWS} students.` });
      break;
    }
    const values = {};
    columns.forEach((field, col) => {
      if (field && row[col]?.text) values[field] = row[col];
    });
    const { value, problems } = mapRow(values, resolver);
    if (problems.length) {
      if (errors.length < MAX_REPORTED_ERRORS) errors.push({ row: i + 1, message: problems.join(' ') });
    } else students.push(value);
  }
  if (totalRows === 0 && errors.length === 0) errors.push({ row: null, message: 'The file has no student rows.' });
  return { students, errors, totalRows };
};

// Processing --------------------------------------------------------------------

const actor = 'system:student-import';

/**
 * Claims and runs one job. Validation problems finish the job as FAILED with a row-by-row report;
 * infrastructure errors (storage, database) leave it PROCESSING so the lease expires and it is retried.
 */
export const processImportJob = async (instituteId, jobId) => {
  const job = await withDetachedRoutedTransaction(instituteId, actor, () =>
    studentImportRepository.claim(instituteId, jobId),
  );
  if (!job) return null;

  const buffer = await getObject(job.storageKey);
  const contentType = job.storageKey.endsWith('.xlsx') ? FILE_TYPES.XLSX.contentType : FILE_TYPES.CSV.contentType;
  const ctx = { instituteId, userId: job.createdByUserId, memberId: job.createdBy, ipAddress: null, userAgent: null };

  const fail = (errors, totalRows = null) =>
    withDetachedRoutedTransaction(instituteId, actor, async () => {
      const finished = await studentImportRepository.finish(instituteId, jobId, {
        status: 'FAILED',
        totalRows,
        importedRows: 0,
        errors,
      });
      await auditImport(ctx, 'STUDENT_IMPORT_FAILED', jobId, { totalRows, errorCount: errors.length });
      return finished;
    });

  // Class names resolve, and students are created, in the branch the import was started from.
  const branch = { branchScope: job.branchId, branchId: job.branchId };
  try {
    return await withDetachedRoutedTransaction(
      instituteId,
      `user:${ctx.userId}`,
      async () => {
        const resolver = buildResolver(await studentImportRepository.academicNames(instituteId));
        const parsed = parseImportFile(buffer, contentType, resolver);
        if (parsed.errors.length) {
          throw Object.assign(new Error('import-invalid'), {
            importErrors: parsed.errors,
            totalRows: parsed.totalRows,
          });
        }
        await checkPlanLimit(instituteId, PLAN_LIMIT_METRICS.STUDENTS, { adding: parsed.students.length });
        for (const student of parsed.students) {
          await createStudentRecord(ctx, student);
        }
        const finished = await studentImportRepository.finish(instituteId, jobId, {
          status: 'COMPLETED',
          totalRows: parsed.totalRows,
          importedRows: parsed.students.length,
          errors: [],
        });
        await auditImport(ctx, 'STUDENT_IMPORT_COMPLETED', jobId, { importedRows: parsed.students.length });
        return finished;
      },
      branch,
    );
  } catch (err) {
    if (err.importErrors) return fail(err.importErrors, err.totalRows);
    if (err instanceof SpreadsheetError) return fail([{ row: null, message: err.message }]);
    if (err instanceof AppError && err.isOperational && err.statusCode < 500) {
      return fail([{ row: null, message: err.message }]);
    }
    throw err;
  }
};

/** Worker sweep for one institute: retries due jobs and fails the ones out of attempts. */
export const processDueImportJobs = async (instituteId) => {
  await withDetachedRoutedTransaction(instituteId, actor, () => studentImportRepository.failExhausted(instituteId));
  const ids = await withDetachedRoutedTransaction(instituteId, actor, () =>
    studentImportRepository.listDueIds(instituteId),
  );
  let processed = 0;
  for (const id of ids) {
    try {
      if (await processImportJob(instituteId, id)) processed += 1;
    } catch (err) {
      logger.warn('Student import attempt failed', { jobId: id, reason: err?.code || err?.name });
    }
  }
  return processed;
};
