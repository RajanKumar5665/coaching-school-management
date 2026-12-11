import { withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { assertLiveReferences } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { listMembersWithPermission } from '../user/staff-user.service.js';
import { admissionRepository } from './admission.repository.js';
import { enquiryRepository as repo, OPEN_STATUSES } from './enquiry.repository.js';

// Enquiry pipeline: NEW → CONTACTED / VISIT_SCHEDULED / FOLLOW_UP → CONVERTED (admission request created)
// or LOST (with a reason; a later follow-up may reopen it). CONVERTED is final.

const notFound = () => new AppError('Enquiry not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const stale = () =>
  new AppError('This enquiry was changed by someone else. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });
const closed = (status) =>
  new AppError(
    status === 'CONVERTED'
      ? 'This enquiry was already converted into an admission request.'
      : 'This enquiry is closed as lost. Log a follow-up to reopen it first.',
    { statusCode: 409, code: ERROR_CODES.INVALID_STATE_TRANSITION },
  );

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'admission_enquiry',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

/** Members who may be assigned enquiries: anyone holding the manage-admissions permission (central store). */
export const listCounsellors = (ctx) => listMembersWithPermission(ctx, PERMISSIONS.INSTITUTE_MANAGE_ADMISSIONS);

const assertCounsellor = async (ctx, memberId) => {
  if (!memberId) return;
  const counsellors = await listCounsellors(ctx);
  if (!counsellors.some((c) => c.memberId === memberId)) {
    throw new AppError('The counsellor must be an active staff member who manages admissions.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }
};

const assertNoOpenDuplicate = async (ctx, phone, excludeId = null) => {
  const existing = await repo.findOpenByPhone(ctx.instituteId, phone, excludeId);
  if (existing) {
    throw new AppError(`An open enquiry for this phone number already exists (${existing.studentName}).`, {
      statusCode: 409,
      code: ERROR_CODES.DUPLICATE_RESOURCE,
      details: { enquiryId: existing.id },
    });
  }
};

const assertFutureOrToday = (date) => {
  if (date && date < todayInIndia()) {
    throw new AppError('The next follow-up date cannot be in the past.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }
};

export const listEnquiries = (ctx, { mine, ...query }) =>
  withTenantContext(ctx, () =>
    repo.paginate(
      ctx.instituteId,
      { ...query, counsellorMemberId: mine ? ctx.memberId : query.counsellorMemberId },
      todayInIndia(),
    ),
  );

export const getEnquiry = (ctx, enquiryId) =>
  withTenantContext(ctx, async () => {
    const enquiry = await repo.findById(ctx.instituteId, enquiryId);
    if (!enquiry) throw notFound();
    return { ...enquiry, followUps: await repo.listFollowUps(ctx.instituteId, enquiryId) };
  });

export const createEnquiry = async (ctx, payload) => {
  await assertCounsellor(ctx, payload.counsellorMemberId);
  assertFutureOrToday(payload.nextFollowUpOn);
  return withTenantContext(ctx, async () => {
    await assertLiveReferences(ctx.instituteId, { standardId: payload.standardId, courseId: payload.courseId });
    await assertNoOpenDuplicate(ctx, payload.phone);
    const { id } = await repo.insert(ctx.instituteId, payload, `user:${ctx.userId}`);
    await audit(ctx, 'ENQUIRY_CREATED', id, { source: payload.source });
    return repo.findById(ctx.instituteId, id);
  });
};

/** Edits the details of an open enquiry. Status changes go through follow-ups and conversion. */
export const updateEnquiry = async (ctx, enquiryId, { version, ...changes }) => {
  await assertCounsellor(ctx, changes.counsellorMemberId);
  return withTenantContext(ctx, async () => {
    const locked = await repo.lock(ctx.instituteId, enquiryId);
    if (!locked) throw notFound();
    if (locked.version !== version) throw stale();
    if (!OPEN_STATUSES.includes(locked.status)) throw closed(locked.status);

    const current = await repo.findById(ctx.instituteId, enquiryId);
    // An unchanged (possibly overdue) date may be resent by an edit form; a new date must not be past.
    if (changes.nextFollowUpOn !== current.nextFollowUpOn) assertFutureOrToday(changes.nextFollowUpOn);
    const next = { ...current, ...changes };
    // Choosing a class clears the course of interest and the other way round.
    if (changes.standardId) next.courseId = changes.courseId ?? null;
    if (changes.courseId) next.standardId = changes.standardId ?? null;
    if (next.standardId && next.courseId) {
      throw new AppError('Choose either a class or a course of interest, not both.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    await assertLiveReferences(ctx.instituteId, { standardId: next.standardId, courseId: next.courseId });
    if (changes.phone && changes.phone !== current.phone) await assertNoOpenDuplicate(ctx, changes.phone, enquiryId);

    const updated = await repo.update(ctx.instituteId, enquiryId, version, next);
    if (!updated) throw stale();
    await audit(ctx, 'ENQUIRY_UPDATED', enquiryId, { fields: Object.keys(changes) });
    return repo.findById(ctx.instituteId, enquiryId);
  });
};

/**
 * Logs a contact with the family and moves the enquiry: the new status, the next follow-up date (reminder)
 * and, when lost, the reason. A lost enquiry is reopened by a follow-up with an open status.
 */
export const addFollowUp = (ctx, enquiryId, { channel, note, status, nextFollowUpOn, lostReason }) => {
  assertFutureOrToday(nextFollowUpOn);
  return withTenantContext(ctx, async () => {
    const locked = await repo.lock(ctx.instituteId, enquiryId);
    if (!locked) throw notFound();
    if (locked.status === 'CONVERTED') throw closed(locked.status);
    const current = await repo.findById(ctx.instituteId, enquiryId);
    // Reopening a lost enquiry: make sure no other open enquiry took this number meanwhile.
    if (locked.status === 'LOST' && status !== 'LOST') await assertNoOpenDuplicate(ctx, current.phone, enquiryId);

    const isLost = status === 'LOST';
    const next = {
      ...current,
      status,
      lostReason: isLost ? lostReason : null,
      nextFollowUpOn: isLost ? null : (nextFollowUpOn ?? null),
    };
    const updated = await repo.update(ctx.instituteId, enquiryId, locked.version, next);
    if (!updated) throw stale();
    await repo.insertFollowUp(ctx.instituteId, {
      enquiryId,
      channel,
      note,
      statusAfter: status,
      nextFollowUpOn: next.nextFollowUpOn,
      memberId: ctx.memberId,
    });
    await audit(ctx, 'ENQUIRY_FOLLOW_UP', enquiryId, { from: locked.status, to: status, channel });
    return getEnquiryInTx(ctx, enquiryId);
  });
};

const getEnquiryInTx = async (ctx, enquiryId) => ({
  ...(await repo.findById(ctx.instituteId, enquiryId)),
  followUps: await repo.listFollowUps(ctx.instituteId, enquiryId),
});

/**
 * Converts an open enquiry into a pending admission request in one transaction: the request is created
 * from the enquiry (plus the details staff add now), the enquiry is marked CONVERTED and linked, and the
 * conversion is logged in the follow-up history.
 */
export const convertEnquiry = (ctx, enquiryId, { version, note, ...extra }) =>
  withTenantContext(ctx, async () => {
    const locked = await repo.lock(ctx.instituteId, enquiryId);
    if (!locked) throw notFound();
    if (locked.version !== version) throw stale();
    if (!OPEN_STATUSES.includes(locked.status)) throw closed(locked.status);

    const enquiry = await repo.findById(ctx.instituteId, enquiryId);
    const courseId = enquiry.courseId ?? undefined;
    if (extra.batchId && !courseId) {
      throw new AppError('A batch can be chosen only for an enquiry about a course.', {
        statusCode: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
    await assertLiveReferences(ctx.instituteId, { batchId: extra.batchId });

    const request = await admissionRepository.create(ctx.instituteId, {
      fullName: enquiry.studentName,
      gender: extra.gender,
      dateOfBirth: extra.dateOfBirth,
      email: enquiry.email ?? undefined,
      phone: extra.studentPhone,
      guardianName: enquiry.guardianName ?? undefined,
      guardianPhone: enquiry.phone,
      address: extra.address,
      standardId: enquiry.standardId ?? undefined,
      courseId,
      batchId: extra.batchId,
      source: 'MANUAL',
    });

    const updated = await repo.update(ctx.instituteId, enquiryId, version, {
      ...enquiry,
      status: 'CONVERTED',
      nextFollowUpOn: null,
      lostReason: null,
      admissionRequestId: request.id,
    });
    if (!updated) throw stale();
    await repo.insertFollowUp(ctx.instituteId, {
      enquiryId,
      channel: 'OTHER',
      note: note || 'Converted into an admission request.',
      statusAfter: 'CONVERTED',
      memberId: ctx.memberId,
    });
    await audit(ctx, 'ENQUIRY_CONVERTED', enquiryId, { admissionRequestId: request.id });
    return { enquiry: await getEnquiryInTx(ctx, enquiryId), admission: request };
  });

export const archiveEnquiry = (ctx, enquiryId, { version }) =>
  withTenantContext(ctx, async () => {
    const locked = await repo.lock(ctx.instituteId, enquiryId);
    if (!locked) throw notFound();
    if (locked.status === 'CONVERTED') throw closed(locked.status);
    const archived = await repo.archive(ctx.instituteId, enquiryId, version);
    if (!archived) throw stale();
    await audit(ctx, 'ENQUIRY_ARCHIVED', enquiryId);
    return { id: enquiryId };
  });

/** Dashboard counts (inside the caller's tenant transaction); a counsellor-only view passes their member id. */
export const enquirySummary = (ctx, { mineOnly = false } = {}) =>
  repo.summary(ctx.instituteId, todayInIndia(), mineOnly ? ctx.memberId : null);
