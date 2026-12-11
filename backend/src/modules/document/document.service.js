import { env } from '../../config/env.js';
import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, INSTITUTE_TYPES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { examinationRepository } from '../examination/examination.repository.js';
import { newVerificationCode } from '../examination/examination.service.js';
import { feeLedgerRepository } from '../fee/fee-ledger.repository.js';
import { instituteRepository } from '../institute/institute.repository.js';
import { DOCUMENT_TYPES, documentTypesFor } from '../institution/institution.constants.js';
import { documentSettingsFor, formatDocumentNumber, profileWithLogoKey } from '../institution/institution.service.js';
import { DOCUMENT_STATUS as S } from './document.constants.js';
import {
  formatDate,
  formatIndiaDate,
  instituteSnapshot,
  loadBranding,
  renderCertificate,
  renderMarksheets,
} from './document-render.js';
import { documentRepository as repo } from './document.repository.js';
import { DETAIL_SCHEMAS } from './document.validation.js';

/**
 * Certificates with an approval workflow (Phase 8): draft -> waiting for approval -> issued, or rejected
 * back to the requester; anything not yet cancelled can be cancelled with a reason. Issuing gives the next
 * number of the type's series (document settings: prefix, year, padding, yearly reset), a verification
 * code, and freezes what is printed (snapshot). Every step is written to the document's history.
 */

const notFound = (what = 'Document') =>
  new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const invalid = (message, details) =>
  new AppError(message, { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR, details });
const conflict = (message, details) =>
  new AppError(message, { statusCode: 409, code: ERROR_CODES.INVALID_STATE_TRANSITION, details });
const forbidden = (message) => new AppError(message, { statusCode: 403, code: ERROR_CODES.FORBIDDEN });
const stale = () =>
  new AppError('This document changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'issued_document',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const canApprove = (ctx) => ctx.permissions.includes(P.DOCUMENTS_APPROVE);
const canRequest = (ctx) => ctx.permissions.includes(P.DOCUMENTS_ISSUE) || canApprove(ctx);
const nameOf = (type) => DOCUMENT_TYPES[type].name;
const verifyUrl = (code) => `${env.INSTITUTE_PORTAL_URL}/results?institute=${encodeURIComponent(code)}`;

const classLabel = (s) =>
  s.standardName
    ? `${s.standardName}${s.sectionName ? ` - ${s.sectionName}` : ''}`
    : s.courseName
      ? `${s.courseName}${s.batchName ? ` - ${s.batchName}` : ''}`
      : null;

/** Checks and normalises the details of one certificate type. */
const checkDetails = (documentType, details, student) => {
  const { value, error } = DETAIL_SCHEMAS[documentType].validate(details, { abortEarly: false, convert: true });
  if (error) {
    throw invalid(
      'Some certificate details are missing or wrong.',
      error.details.map((d) => ({ field: `details.${d.path.join('.')}`, message: d.message })),
    );
  }
  if (documentType === 'COURSE_COMPLETION_CERTIFICATE') {
    value.courseName = value.courseName || student.courseName;
    if (!value.courseName) throw invalid('Name the course: the student is not in a course.');
  }
  if (documentType === 'TRANSFER_CERTIFICATE' && value.dateOfLeaving < student.admissionDate) {
    throw invalid('The date of leaving is before the date of admission.');
  }
  if (value.workingDays == null) delete value.daysPresent;
  return value;
};

const assertTypeApplies = (ctx, documentType) => {
  if (!documentTypesFor(ctx.instituteType).includes(documentType)) {
    throw invalid(`${nameOf(documentType)}s are not available for this institute.`);
  }
};

/** Bonafide certificates are for current students; the others also for students who left. */
const assertStudentEligible = (documentType, student) => {
  if (documentType === 'BONAFIDE_CERTIFICATE' && student.status !== 'ACTIVE') {
    throw conflict('A bonafide certificate is only for a student who is currently studying here.');
  }
};

/** What the current member may do with the document next (for the UI; the server checks again). */
const allowedActions = (ctx, doc) => {
  const open = [S.DRAFT, S.REJECTED].includes(doc.status);
  return {
    edit: open && canRequest(ctx),
    submit: open && canRequest(ctx),
    recall: doc.status === S.PENDING_APPROVAL && canRequest(ctx),
    approve: [S.DRAFT, S.PENDING_APPROVAL].includes(doc.status) && canApprove(ctx),
    reject: doc.status === S.PENDING_APPROVAL && canApprove(ctx),
    cancel: doc.status !== S.CANCELLED && canApprove(ctx),
  };
};

const present = (ctx, doc) => ({ ...doc, name: nameOf(doc.documentType), actions: allowedActions(ctx, doc) });

// Reading ------------------------------------------------------------------------------------------

export const listDocuments = (ctx, query) =>
  withTenantContext(ctx, async () => {
    const page = await repo.paginate(ctx.instituteId, query);

    return { ...page, items: page.items.map(({ snapshot: _snapshot, ...doc }) => present(ctx, doc)) };
  });

/** Number of documents per status (for the approval queue badge). */
export const documentCounts = (ctx) =>
  withTenantContext(ctx, async () =>
    Object.fromEntries((await repo.countsByStatus(ctx.instituteId)).map((r) => [r.status, r.count])),
  );

export const getDocument = (ctx, documentId) =>
  withTenantContext(ctx, async () => {
    const doc = await repo.findById(ctx.instituteId, documentId);
    if (!doc) throw notFound();
    return { ...present(ctx, doc), history: await repo.listEvents(ctx.instituteId, documentId) };
  });

/** Certificate types of this institute, for the "new certificate" form. */
export const listCertificateTypes = (ctx) =>
  documentTypesFor(ctx.instituteType)
    .filter((code) => DETAIL_SCHEMAS[code])
    .map((code) => ({ code, name: nameOf(code) }));

// Workflow -----------------------------------------------------------------------------------------

const lockOpen = async (ctx, documentId, version) => {
  const doc = await repo.lock(ctx.instituteId, documentId);
  if (!doc) throw notFound();
  if (doc.version !== version) throw stale();
  return doc;
};

const step = async (ctx, doc, changes, event) => {
  const saved = await repo.update(ctx.instituteId, doc.id, doc.version, changes);
  if (!saved) throw stale();
  await repo.insertEvent(ctx.instituteId, {
    documentId: doc.id,
    fromStatus: doc.status,
    toStatus: changes.status ?? doc.status,
    actorId: ctx.userId,
    ...event,
  });
  return saved;
};

export const createDocument = (ctx, { documentType, studentId, details, submit }) => {
  assertTypeApplies(ctx, documentType);
  return withTenantContext(ctx, async () => {
    const student = await repo.studentFacts(ctx.instituteId, studentId);
    if (!student) throw notFound('Student');
    assertStudentEligible(documentType, student);
    const clean = checkDetails(documentType, details, student);
    const { id } = await repo.insert(ctx.instituteId, {
      documentType,
      studentId,
      details: clean,
      requestedBy: ctx.userId,
    });
    await repo.insertEvent(ctx.instituteId, {
      documentId: id,
      action: 'CREATED',
      toStatus: S.DRAFT,
      actorId: ctx.userId,
    });
    if (submit) {
      const draft = await repo.lock(ctx.instituteId, id);
      await step(ctx, draft, { status: S.PENDING_APPROVAL, submitted_at: new Date() }, { action: 'SUBMITTED' });
    }
    await audit(ctx, 'DOCUMENT_CREATED', id, { documentType, studentId, submitted: submit });
    return present(ctx, await repo.findById(ctx.instituteId, id));
  });
};

/** Edits a draft or rejected document; a rejected one goes back to draft. */
export const updateDocument = (ctx, documentId, { version, details }) =>
  withTenantContext(ctx, async () => {
    const doc = await lockOpen(ctx, documentId, version);
    if (![S.DRAFT, S.REJECTED].includes(doc.status)) {
      throw conflict('Only a draft or a rejected document can be edited.');
    }
    const student = await repo.studentFacts(ctx.instituteId, doc.studentId);
    if (!student) throw notFound('Student');
    const clean = checkDetails(doc.documentType, details, student);
    await step(ctx, doc, { details: clean, status: S.DRAFT }, { action: 'UPDATED' });
    await audit(ctx, 'DOCUMENT_UPDATED', documentId, { documentType: doc.documentType });
    return getDocument(ctx, documentId);
  });

export const submitDocument = (ctx, documentId, { version }) =>
  withTenantContext(ctx, async () => {
    const doc = await lockOpen(ctx, documentId, version);
    if (![S.DRAFT, S.REJECTED].includes(doc.status)) {
      throw conflict('Only a draft or a rejected document can be sent for approval.');
    }
    await step(ctx, doc, { status: S.PENDING_APPROVAL, submitted_at: new Date() }, { action: 'SUBMITTED' });
    await audit(ctx, 'DOCUMENT_SUBMITTED', documentId, { documentType: doc.documentType });
    return getDocument(ctx, documentId);
  });

export const recallDocument = (ctx, documentId, { version }) =>
  withTenantContext(ctx, async () => {
    const doc = await lockOpen(ctx, documentId, version);
    if (doc.status !== S.PENDING_APPROVAL) throw conflict('Only a document waiting for approval can be recalled.');
    await step(ctx, doc, { status: S.DRAFT }, { action: 'RECALLED' });
    await audit(ctx, 'DOCUMENT_RECALLED', documentId, { documentType: doc.documentType });
    return getDocument(ctx, documentId);
  });

export const rejectDocument = (ctx, documentId, { version, note }) =>
  withTenantContext(ctx, async () => {
    if (!canApprove(ctx)) throw forbidden('You cannot approve or reject documents.');
    const doc = await lockOpen(ctx, documentId, version);
    if (doc.status !== S.PENDING_APPROVAL) throw conflict('Only a document waiting for approval can be rejected.');
    await step(
      ctx,
      doc,
      { status: S.REJECTED, decided_by: ctx.userId, decided_at: new Date(), decision_note: note },
      { action: 'REJECTED', note },
    );
    await audit(ctx, 'DOCUMENT_REJECTED', documentId, { documentType: doc.documentType });
    return getDocument(ctx, documentId);
  });

/** Settings as frozen into an issued document (only assets that may appear on it). */
const frozenSettings = (settings, branding) => ({
  templateKey: settings.templateKey,
  showLogo: settings.showLogo,
  footerText: settings.footerText,
  signatureId: branding.signature?.id ?? null,
  stampId: branding.stamp?.id ?? null,
  signaturePosition: settings.signaturePosition,
});

const institutePrintData = async (ctx) => {
  const institute = await instituteRepository.findTenantProfile(ctx.instituteId);
  if (!institute) throw notFound('Institute');
  return instituteSnapshot(institute, await profileWithLogoKey(ctx.instituteId));
};

/**
 * Approves and issues a draft or a document waiting for approval: numbers it, freezes the snapshot and, for
 * a transfer certificate, marks an active student as transferred. Refuses a transfer certificate while fees
 * are outstanding unless the request carries a note on the dues.
 */
export const approveDocument = (ctx, documentId, { version, note }) =>
  withTenantContext(ctx, async () => {
    if (!canApprove(ctx)) throw forbidden('You cannot approve or reject documents.');
    const doc = await lockOpen(ctx, documentId, version);
    if (![S.DRAFT, S.PENDING_APPROVAL].includes(doc.status)) {
      throw conflict(
        doc.status === S.REJECTED
          ? 'This document was rejected; it must be edited or sent for approval again.'
          : 'This document cannot be issued.',
      );
    }
    assertTypeApplies(ctx, doc.documentType);
    const student = await repo.studentFacts(ctx.instituteId, doc.studentId);
    if (!student) throw notFound('Student');
    assertStudentEligible(doc.documentType, student);

    let dues = null;
    if (doc.documentType === 'TRANSFER_CERTIFICATE') {
      const totals = await feeLedgerRepository.ledgerTotals(ctx.instituteId, doc.studentId, todayInIndia());
      const outstandingPaise = Number(totals.outstandingPaise);
      if (outstandingPaise > 0 && !doc.details.duesNote) {
        throw conflict(
          `The student has Rs. ${(outstandingPaise / 100).toFixed(2)} in unpaid fees. Collect them, or add a note on the dues to the certificate before issuing it.`,
          { outstandingPaise },
        );
      }
      dues = { cleared: outstandingPaise === 0, outstandingPaise };
    }

    const settings = await documentSettingsFor(ctx.instituteId, doc.documentType);
    const branding = await loadBranding(ctx.instituteId, settings, { documentType: doc.documentType });
    const year = Number(todayInIndia().slice(0, 4));
    const value = await repo.nextNumber(ctx.instituteId, doc.documentType, settings.resetYearly ? year : 0);
    const number = formatDocumentNumber(settings, year, value);
    const issuedAt = new Date();
    const snapshot = {
      institute: await institutePrintData(ctx),
      student: { ...student, classLabel: classLabel(student) },
      settings: frozenSettings(settings, branding),
      dues,
    };
    await step(
      ctx,
      doc,
      {
        status: S.ISSUED,
        decided_by: ctx.userId,
        decided_at: issuedAt,
        decision_note: note || null,
        issued_at: issuedAt,
        document_number: number,
        verification_code: newVerificationCode(),
        snapshot,
      },
      { action: 'ISSUED', note: note || null },
    );
    if (doc.documentType === 'TRANSFER_CERTIFICATE') {
      const moved = await repo.markTransferred(ctx.instituteId, doc.studentId, `Transfer certificate ${number}`);
      if (moved) {
        await recordAudit({
          instituteId: ctx.instituteId,
          actor: `user:${ctx.userId}`,
          action: 'STUDENT_STATUS_CHANGED',
          resourceType: 'student',
          resourceId: doc.studentId,
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
          metadata: { status: 'TRANSFERRED', reason: 'transfer certificate issued', documentNumber: number },
        });
      }
    }
    await audit(ctx, 'DOCUMENT_ISSUED', documentId, { documentType: doc.documentType, documentNumber: number });
    return getDocument(ctx, documentId);
  });

/** Cancels any document that is not cancelled yet. An issued number is never reused. */
export const cancelDocument = (ctx, documentId, { version, reason }) =>
  withTenantContext(ctx, async () => {
    if (!canApprove(ctx)) throw forbidden('You cannot cancel documents.');
    const doc = await lockOpen(ctx, documentId, version);
    if (doc.status === S.CANCELLED) throw conflict('This document is already cancelled.');
    await step(
      ctx,
      doc,
      { status: S.CANCELLED, cancelled_by: ctx.userId, cancelled_at: new Date(), cancel_reason: reason },
      { action: 'CANCELLED', note: reason },
    );
    await audit(ctx, 'DOCUMENT_CANCELLED', documentId, {
      documentType: doc.documentType,
      documentNumber: doc.documentNumber,
    });
    return getDocument(ctx, documentId);
  });

// PDFs ---------------------------------------------------------------------------------------------

/**
 * The certificate as PDF. Issued and cancelled-after-issue documents print from their snapshot (the same
 * text and signature as on the day of issue; logo and images are read from storage); drafts print a
 * preview with today's record and settings and a "not valid" banner. Printing an issued one is recorded.
 */
export const documentPdf = (ctx, documentId) =>
  withTenantContext(ctx, async () => {
    const doc = await repo.findById(ctx.instituteId, documentId);
    if (!doc) throw notFound();
    return renderDocumentPdf(ctx, doc);
  });

// Student portal (Phase 9): a student sees and downloads only their own issued (or later cancelled)
// certificates. Drafts and requests waiting for approval stay with staff.

/** The student's issued and cancelled certificates, newest first (inside the caller's transaction). */
export const certificatesForStudent = async (ctx, studentId) =>
  (await repo.issuedForStudent(ctx.instituteId, studentId)).map((doc) => ({ ...doc, name: nameOf(doc.documentType) }));

export const studentCertificatePdf = (ctx, studentId, documentId) =>
  withTenantContext(ctx, async () => {
    const doc = await repo.findById(ctx.instituteId, documentId);
    if (!doc || doc.studentId !== studentId || !doc.snapshot) throw notFound();
    return renderDocumentPdf(ctx, doc);
  });

const renderDocumentPdf = async (ctx, doc) => {
  const documentId = doc.id;
  {
    let data;
    let branding;
    if (doc.snapshot) {
      const { institute, student, settings, dues } = doc.snapshot;
      branding = await loadBranding(ctx.instituteId, settings, { documentType: doc.documentType, strict: false });
      data = {
        institute,
        student,
        settings,
        dues,
        number: doc.documentNumber,
        issuedOn: formatIndiaDate(doc.issuedAt),
      };
    } else {
      const facts = await repo.studentFacts(ctx.instituteId, doc.studentId);
      const settings = await documentSettingsFor(ctx.instituteId, doc.documentType);
      branding = await loadBranding(ctx.instituteId, settings, { documentType: doc.documentType });
      data = {
        institute: await institutePrintData(ctx),
        student: { ...facts, classLabel: classLabel(facts) },
        settings,
        dues: null,
        number: null,
        issuedOn: null,
      };
    }
    const details =
      doc.documentType === 'TRANSFER_CERTIFICATE'
        ? { ...doc.details, duesCleared: data.dues ? data.dues.cleared : !doc.details.duesNote }
        : doc.details;
    const pdf = renderCertificate(
      {
        documentType: doc.documentType,
        name: nameOf(doc.documentType),
        status: doc.status,
        cancelReason: doc.cancelReason,
        templateKey: data.settings.templateKey,
        number: data.number,
        verificationCode: doc.verificationCode,
        verifyUrl: doc.verificationCode ? verifyUrl(data.institute.code) : null,
        issuedOn: data.issuedOn,
        institute: data.institute,
        student: data.student,
        details,
        settings: data.settings,
      },
      branding,
    );
    if (doc.snapshot) {
      await repo.insertEvent(ctx.instituteId, {
        documentId,
        action: 'DOWNLOADED',
        fromStatus: doc.status,
        toStatus: doc.status,
        actorId: ctx.userId,
      });
    }
    const slug = (doc.documentNumber ?? `draft-${doc.studentCode}`).replace(/[^A-Za-z0-9-]+/g, '-');
    return { fileName: `${doc.documentType.toLowerCase().replace(/_/g, '-')}-${slug}.pdf`, pdf };
  }
};

/**
 * Marksheets of a published exam as PDF: every current result (or one student's). The first print of a
 * result gives it the next marksheet number; later prints reuse it. Corrected results (published again)
 * are new results and get new numbers.
 */
export const marksheetPdf = (ctx, examId, { studentId } = {}) =>
  withTenantContext(ctx, async () => {
    const exam = await examinationRepository.findById(ctx.instituteId, examId);
    if (!exam) throw notFound('Exam');
    if (exam.status !== 'PUBLISHED') throw conflict('Marksheets are available once the result is published.');
    const results = studentId
      ? [await examinationRepository.publishedResult(ctx.instituteId, examId, studentId)].filter(Boolean)
      : await examinationRepository.publishedResults(ctx.instituteId, examId);
    if (!results.length) throw notFound('Result');

    const settings = await documentSettingsFor(ctx.instituteId, 'MARKSHEET');
    const numbers = new Map(
      (
        await repo.marksheetNumbers(
          ctx.instituteId,
          results.map((r) => r.id),
        )
      ).map((n) => [n.resultId, n.documentNumber]),
    );
    const year = Number(todayInIndia().slice(0, 4));
    let numbered = 0;
    for (const result of results) {
      if (numbers.has(result.id)) continue;
      const value = await repo.nextNumber(ctx.instituteId, 'MARKSHEET', settings.resetYearly ? year : 0);
      const saved = await repo.insertMarksheetNumber(
        ctx.instituteId,
        result.id,
        formatDocumentNumber(settings, year, value),
        ctx.userId,
      );
      if (!saved) throw stale();
      numbers.set(result.id, saved.documentNumber);
      numbered += 1;
    }

    const institute = await institutePrintData(ctx);
    const branding = await loadBranding(ctx.instituteId, settings, { documentType: 'MARKSHEET' });
    const pdf = renderMarksheets({
      exam,
      entries: results.map((result) => ({ result, number: numbers.get(result.id) })),
      institute,
      settings,
      branding,
      title: ctx.instituteType === INSTITUTE_TYPES.COACHING ? 'Report card' : 'Marksheet',
      verifyUrl: verifyUrl(institute.code),
    });
    await recordAudit({
      instituteId: ctx.instituteId,
      actor: `user:${ctx.userId}`,
      action: 'MARKSHEETS_PRINTED',
      resourceType: 'exam',
      resourceId: examId,
      ipAddress: ctx.ipAddress || null,
      userAgent: ctx.userAgent || null,
      metadata: { count: results.length, newlyNumbered: numbered, studentId: studentId ?? null },
    });
    const base = studentId
      ? `marksheet-${results[0].studentCode}`
      : `marksheets-${formatDate(exam.startsOn) || 'exam'}`;
    return { fileName: `${base.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`, pdf };
  });
