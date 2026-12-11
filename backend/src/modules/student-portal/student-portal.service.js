import { withTenantContext } from '../../database/transaction.js';
import { isRazorpayConfigured } from '../../integrations/payment/razorpay.integration.js';
import { ERROR_CODES, MODULES, MODULE_STATES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { addDays, todayInIndia } from '../../shared/utils/date.util.js';
import { attendanceRepository } from '../attendance/attendance.repository.js';
import { calendarRepository } from '../calendar/calendar.repository.js';
import { certificatesForStudent, marksheetPdf, studentCertificatePdf } from '../document/document.service.js';
import { onlineExamRepository } from '../examination/online-exam.repository.js';
import { feeLedgerRepository } from '../fee/fee-ledger.repository.js';
import { createFeeOrder, verifyFeeOrderPayment } from '../fee/fee-online.service.js';
import { feeOnlineRepository } from '../fee/fee-online.repository.js';
import { feeRepository } from '../fee/fee.repository.js';
import { DOCUMENT_TYPES } from '../institution/institution.constants.js';
import { noticesForStudent } from '../notice/notice.service.js';
import { buildStudentIdCard } from '../student/student-id-card.service.js';
import { DAY_NAMES, isoWeekday } from '../timetable/timetable.service.js';
import { timetableRepository } from '../timetable/timetable.repository.js';
import { batchIdsOf, classLabelOf, requireOwnStudent } from './own-student.js';
import { studentPortalRepository as repo } from './student-portal.repository.js';

/**
 * Student application (Phase 9). Every function works on the record linked to the signed-in account
 * (own-student.js), never on an id from the client; another student's invoice, receipt, certificate or
 * order is "not found". Reading documents, results and the fee statement is allowed after the student
 * leaves (TRANSFERRED, PASSED_OUT); everything else needs an ACTIVE record.
 */

const notFound = (what) => new AppError(`${what} not found.`, { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

const enabled = (ctx, code) => ctx.modules?.[code] === MODULE_STATES.ENABLED;
const can = (ctx, permission) => ctx.permissions.includes(permission);

/** Which parts of the app this student can use (the server checks each call again). */
const featuresFor = (ctx) => {
  const academics = enabled(ctx, MODULES.ACADEMICS);
  return {
    timetable: academics && enabled(ctx, MODULES.TIMETABLE),
    calendar: enabled(ctx, MODULES.TIMETABLE),
    attendance: enabled(ctx, MODULES.STUDENT_ATTENDANCE) && can(ctx, P.STUDENT_VIEW_OWN_ATTENDANCE),
    fees: enabled(ctx, MODULES.FEES) && can(ctx, P.STUDENT_VIEW_OWN_FEES),
    payOnline: enabled(ctx, MODULES.FEES) && can(ctx, P.STUDENT_VIEW_OWN_FEES) && isRazorpayConfigured(),
    homework: academics && enabled(ctx, MODULES.ASSIGNMENTS) && can(ctx, P.STUDENT_SUBMIT_ASSIGNMENTS),
    tests: academics && enabled(ctx, MODULES.EXAMINATIONS) && can(ctx, P.STUDENT_TAKE_EXAMS),
    results: academics && enabled(ctx, MODULES.EXAMINATIONS) && can(ctx, P.STUDENT_TAKE_EXAMS),
    marksheetPdf:
      academics &&
      enabled(ctx, MODULES.EXAMINATIONS) &&
      enabled(ctx, MODULES.DOCUMENTS) &&
      can(ctx, P.STUDENT_TAKE_EXAMS),
    certificates: enabled(ctx, MODULES.DOCUMENTS) && can(ctx, P.STUDENT_VIEW_OWN_PROFILE),
    idCard: can(ctx, P.STUDENT_VIEW_OWN_PROFILE),
    notices: enabled(ctx, MODULES.NOTIFICATIONS),
    aiPractice: enabled(ctx, MODULES.AI_QUESTIONS) && can(ctx, P.STUDENT_TAKE_EXAMS),
  };
};

const profileOf = (student) => ({
  id: student.id,
  fullName: student.fullName,
  studentCode: student.studentCode,
  status: student.status,
  gender: student.gender,
  dateOfBirth: student.dateOfBirth,
  admissionDate: student.admissionDate,
  rollNumber: student.rollNumber,
  email: student.email,
  phone: student.phone,
  branchName: student.branchName,
  classLabel: classLabelOf(student),
  standardName: student.standardName,
  sectionName: student.sectionName,
  courseName: student.courseName,
  batchName: student.batchName,
  sessionName: student.sessionName,
});

// Home ---------------------------------------------------------------------------------------------

/** Profile, features, unread notifications, today's periods, open tests, homework due and fees due. */
export const getHome = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    const features = featuresFor(ctx);
    const active = student.status === 'ACTIVE';
    const today = todayInIndia();
    const groups = groupsOf(student);

    const periodsToday =
      active && features.timetable
        ? (await periodsOf(ctx, groups)).filter((p) => p.dayOfWeek === isoWeekday(today))
        : [];
    const tests =
      active && features.tests ? await onlineExamRepository.papersForStudent(ctx.instituteId, student.id) : [];
    const fees = features.fees ? await feeLedgerRepository.ledgerTotals(ctx.instituteId, student.id, today) : null;
    const feed = await buildFeed(ctx, student, features);

    return {
      student: profileOf(student),
      instituteType: ctx.instituteType,
      features: { ...features, active },
      today,
      periodsToday,
      openTests: tests.filter((t) => !t.submittedAt && new Date(t.closesAt).getTime() > Date.now()).length,
      fees: fees && { outstandingPaise: Number(fees.outstandingPaise), overduePaise: Number(fees.overduePaise) },
      unread: feed.unread,
      latest: feed.items.slice(0, 5),
    };
  });

export const getProfile = (ctx) =>
  withTenantContext(ctx, async () => ({
    ...profileOf(await requireOwnStudent(ctx, { allowInactive: true })),
    features: featuresFor(ctx),
  }));

// Timetable and calendar ---------------------------------------------------------------------------

const groupsOf = (student) => [
  ...(student.sectionId ? [{ sectionId: student.sectionId, batchId: null }] : []),
  ...batchIdsOf(student).map((batchId) => ({ sectionId: null, batchId })),
];

const periodsOf = async (ctx, groups) =>
  (await Promise.all(groups.map((g) => timetableRepository.listForGroup(ctx.instituteId, g))))
    .flat()
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startsAt.localeCompare(b.startsAt));

/** The week's periods of the student's section or batches (a coaching student may attend several). */
export const getTimetable = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    return {
      today: isoWeekday(todayInIndia()),
      days: DAY_NAMES,
      entries: (await periodsOf(ctx, groupsOf(student))).map(
        ({ teacherId: _t, version: _v, createdAt: _c, updatedAt: _u, ...e }) => e,
      ),
    };
  });

/** Holidays, exams and events of the student's branch and of the whole institute. */
export const getCalendar = (ctx, { from, to }) =>
  withTenantContext(ctx, async () => {
    await requireOwnStudent(ctx);
    const start = from ?? todayInIndia();
    const end = to ?? addDays(start, 90);
    return { from: start, to: end, events: await calendarRepository.list(ctx.instituteId, { from: start, to: end }) };
  });

// Attendance ---------------------------------------------------------------------------------------

const monthBounds = (month) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
};

/** The student's marks for one month with totals and the attendance percentage (present + late). */
export const getAttendance = (ctx, { month }) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    const { from, to } = monthBounds(month ?? todayInIndia().slice(0, 7));
    const [days, totals] = await Promise.all([
      attendanceRepository.studentHistory({ instituteId: ctx.instituteId, studentId: student.id, from, to }),
      repo.attendanceTotals(ctx.instituteId, student.id, from, to),
    ]);
    const percentage = totals.marked ? Math.round((1000 * (totals.present + totals.late)) / totals.marked) / 10 : null;
    return { month: from.slice(0, 7), from, to, totals: { ...totals, percentage }, days };
  });

// Fees ---------------------------------------------------------------------------------------------

/** Invoices, payments with receipts, totals and the running statement. */
export const getFees = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    const [totals, invoices, payments, statement] = await Promise.all([
      feeLedgerRepository.ledgerTotals(ctx.instituteId, student.id, todayInIndia()),
      repo.invoices(ctx.instituteId, student.id),
      feeRepository.paginatePayments(ctx.instituteId, { studentId: student.id, page: 1, limit: 100 }),
      feeLedgerRepository.ledgerEntries(ctx.instituteId, student.id),
    ]);
    return {
      totals,
      invoices,
      payments: payments.items.map(({ studentName: _n, studentId: _s, ...p }) => p),
      statement,
      payOnline: isRazorpayConfigured() && student.status === 'ACTIVE',
    };
  });

export const getReceipt = (ctx, receiptId) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    const receipt = await feeRepository.findReceipt(ctx.instituteId, receiptId);
    if (!receipt || receipt.studentId !== student.id) throw notFound('Receipt');
    return receipt;
  });

/** Starts an online payment (Razorpay) for one of the student's own open invoices. */
export const payInvoice = async (ctx, invoiceId, { amountPaise }) => {
  await withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx);
    const invoice = await feeRepository.findInvoice(ctx.instituteId, invoiceId);
    if (!invoice || invoice.studentId !== student.id) throw notFound('Invoice');
  });
  return createFeeOrder(ctx, invoiceId, { amountPaise });
};

/** Checkout callback for the student's own order; settlement is the same as for staff and the webhook. */
export const confirmPayment = async (ctx, orderId, body) => {
  await withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    const order = await feeOnlineRepository.findOrder(ctx.instituteId, orderId);
    if (!order || order.studentId !== student.id) throw notFound('Payment order');
  });
  return verifyFeeOrderPayment(ctx, orderId, body);
};

// Documents ----------------------------------------------------------------------------------------

export const listCertificates = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    return certificatesForStudent(ctx, student.id);
  });

export const certificatePdf = async (ctx, documentId) => {
  const student = await withTenantContext(ctx, () => requireOwnStudent(ctx, { allowInactive: true }));
  return studentCertificatePdf(ctx, student.id, documentId);
};

/** Numbered marksheet (report card for coaching) of one of the student's published results. */
export const ownMarksheetPdf = async (ctx, examId) => {
  const student = await withTenantContext(ctx, () => requireOwnStudent(ctx, { allowInactive: true }));
  return marksheetPdf(ctx, examId, { studentId: student.id });
};

export const ownIdCard = async (ctx) => {
  const student = await withTenantContext(ctx, () => requireOwnStudent(ctx));
  return buildStudentIdCard(ctx, student.id);
};

// Notifications ------------------------------------------------------------------------------------

const certificateName = (type) => DOCUMENT_TYPES[type]?.name ?? 'Certificate';

const ACTIVITY = {
  HOMEWORK_ASSIGNED: (r) => ({
    title: `New homework: ${r.title}`,
    body: r.detail,
    link: { screen: 'homework', id: r.ref },
  }),
  HOMEWORK_REVIEWED: (r) => ({
    title: `Homework checked: ${r.title}`,
    body: r.detail,
    link: { screen: 'homework', id: r.ref },
  }),
  HOMEWORK_RETURNED: (r) => ({
    title: `Homework returned for redo: ${r.title}`,
    body: 'Read the feedback and hand it in again.',
    link: { screen: 'homework', id: r.ref },
  }),
  RESULT_PUBLISHED: (r) => ({
    title: `Result published: ${r.title}`,
    body: r.detail,
    link: { screen: 'results', id: r.ref },
  }),
  CERTIFICATE_ISSUED: (r) => ({
    title: `${certificateName(r.title)} issued`,
    body: r.detail,
    link: { screen: 'documents', id: r.ref },
  }),
  FEE_INVOICE: (r) => ({ title: `Fee due: ${r.title}`, body: r.detail, link: { screen: 'fees', id: r.ref } }),
  FEE_PAID: (r) => ({
    title: `Payment received: ${r.title}`,
    body: r.detail ? `Receipt ${r.detail}` : null,
    link: { screen: 'fees', id: r.ref },
  }),
};

const FEATURE_OF = {
  HOMEWORK_ASSIGNED: 'homework',
  HOMEWORK_REVIEWED: 'homework',
  HOMEWORK_RETURNED: 'homework',
  RESULT_PUBLISHED: 'results',
  CERTIFICATE_ISSUED: 'certificates',
  FEE_INVOICE: 'fees',
  FEE_PAID: 'fees',
};

/**
 * The notification list: notices addressed to the student plus recent events from their own records.
 * Built from the records themselves (nothing is copied), so it is always consistent with them; only the
 * "seen" time is stored. Inside the caller's transaction.
 */
const buildFeed = async (ctx, student, features) => {
  const scoped = { ...student, batchIds: batchIdsOf(student) };
  const [notices, activity, state] = await Promise.all([
    features.notices ? noticesForStudent(ctx, scoped) : [],
    repo.activity(ctx.instituteId, { studentId: student.id, sectionId: student.sectionId, batchIds: scoped.batchIds }),
    repo.seenAt(ctx.instituteId, student.id),
  ]);
  const items = [
    ...notices.map((n) => ({
      id: `NOTICE:${n.id}`,
      kind: 'NOTICE',
      at: n.publishAt,
      title: n.title,
      body: n.body,
      pinned: n.pinned,
      from: n.audienceLabel,
      link: { screen: 'notices', id: n.id },
    })),
    ...activity
      .filter((r) => features[FEATURE_OF[r.kind]])
      .map((r) => ({ id: `${r.kind}:${r.ref}`, kind: r.kind, at: r.at, pinned: false, ...ACTIVITY[r.kind](r) })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  const seenAt = state?.seenAt ? new Date(state.seenAt).getTime() : null;
  const withRead = items.map((item) => ({ ...item, unread: seenAt === null || new Date(item.at).getTime() > seenAt }));
  return { items: withRead, unread: withRead.filter((i) => i.unread).length, seenAt: state?.seenAt ?? null };
};

export const getNotifications = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    return buildFeed(ctx, student, featuresFor(ctx));
  });

/** Marks everything up to now as seen (the unread count drops to zero). */
export const markNotificationsSeen = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    return repo.markSeen(ctx.instituteId, student.id);
  });

export const getNotices = (ctx) =>
  withTenantContext(ctx, async () => {
    const student = await requireOwnStudent(ctx, { allowInactive: true });
    return noticesForStudent(ctx, { ...student, batchIds: batchIdsOf(student) }, { limit: 100 });
  });
