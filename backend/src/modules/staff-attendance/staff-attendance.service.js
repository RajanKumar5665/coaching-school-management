import crypto from 'node:crypto';

import { withTenantContext } from '../../database/transaction.js';
import {
  buildStorageKey,
  createDownloadUrl,
  deleteObject,
  putObject,
} from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { recordAudit } from '../audit/audit.service.js';
import {
  checkInStatus,
  finalStatus,
  haversineMeters,
  integrityFlags,
  localParts,
  withinWindow,
  workedMinutes,
} from './staff-attendance.helper.js';
import { staffAttendanceRepository as repo } from './staff-attendance.repository.js';

/**
 * Staff GPS + live selfie attendance (Phase 3A). Every rule is enforced here on the server:
 * fresh single-use challenge, privacy notice acceptance, GPS accuracy and Haversine geofence,
 * check-in window, one open record per person (plus the partial unique index), distinct selfies,
 * server timestamps and server-computed worked minutes and status. Client signals become flags.
 * GPS and photos are evidence of presence, not proof.
 */

export const CHALLENGE_TTL_SECONDS = 120;
export const SELFIE_MAX_BYTES = 5 * 1024 * 1024;

const fail = (statusCode, code, message, details) => new AppError(message, { statusCode, code, details });
const notFound = (what) => fail(404, ERROR_CODES.NOT_FOUND, `${what} not found.`);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const actorOf = (ctx) => `user:${ctx.userId}`;
const has = (ctx, permission) => ctx.permissions?.includes(permission);

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: actorOf(ctx),
    action,
    resourceType: 'staff_attendance',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const loadSettings = async (ctx, opts) => {
  const settings = await repo.getSettings(ctx.instituteId, opts);
  if (!settings) throw fail(409, ERROR_CODES.ATTENDANCE_NOT_CONFIGURED, 'Staff attendance is not set up yet.');
  return settings;
};

const isConfigured = (s) => s.latitude !== null && s.latitude !== undefined && s.longitude !== null;

/** What a staff member's device needs: never the exact workplace coordinates. */
const staffView = (s) => ({
  configured: isConfigured(s),
  allowedRadiusMeters: s.allowedRadiusMeters,
  maxGpsAccuracyMeters: s.maxGpsAccuracyMeters,
  workingStartTime: s.workingStartTime,
  workingEndTime: s.workingEndTime,
  checkInWindowStart: s.checkInWindowStart,
  checkInWindowEnd: s.checkInWindowEnd,
  allowMultipleShifts: s.allowMultipleShifts,
  privacyNoticeVersion: s.privacyNoticeVersion,
  privacyNoticeText: s.privacyNoticeText,
  timezone: s.timezone,
});

// Settings --------------------------------------------------------------------------------------

export const getSettings = (ctx) =>
  withTenantContext(ctx, async () => {
    const settings = await loadSettings(ctx);
    return has(ctx, P.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS)
      ? { ...settings, configured: isConfigured(settings) }
      : staffView(settings);
  });

export const updateSettings = (ctx, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    const current = await loadSettings(ctx, { forUpdate: true });
    const merged = { ...current, ...changes };
    if (merged.checkInWindowStart > merged.checkInWindowEnd) {
      throw fail(400, ERROR_CODES.VALIDATION_ERROR, 'The check-in window must start before it ends.');
    }
    if (merged.workingStartTime >= merged.workingEndTime) {
      throw fail(400, ERROR_CODES.VALIDATION_ERROR, 'Working hours must start before they end.');
    }
    // A changed notice gets a new version, so every staff member must accept it again.
    if (changes.privacyNoticeText !== undefined && changes.privacyNoticeText !== current.privacyNoticeText) {
      changes.privacyNoticeVersion = current.privacyNoticeVersion + 1;
    } else delete changes.privacyNoticeText;
    const updated = await repo.updateSettings(ctx.instituteId, changes, version);
    if (!updated)
      throw fail(409, ERROR_CODES.STALE_RESOURCE, 'Settings were changed by someone else. Reload and try again.');
    await audit(ctx, 'STAFF_ATTENDANCE_SETTINGS_UPDATED', updated.id, { fields: Object.keys(changes) });
    return { ...updated, configured: isConfigured(updated) };
  });

// Challenge and today ----------------------------------------------------------------------------

export const issueChallenge = (ctx, { action }) =>
  withTenantContext(ctx, async () => {
    const settings = await loadSettings(ctx);
    if (!isConfigured(settings)) {
      throw fail(409, ERROR_CODES.ATTENDANCE_NOT_CONFIGURED, 'Your institute has not set the attendance location yet.');
    }
    const nonce = crypto.randomBytes(24).toString('base64url');
    const challenge = await repo.createChallenge(
      ctx.instituteId,
      ctx.memberId,
      action,
      sha256(nonce),
      CHALLENGE_TTL_SECONDS,
    );
    return { challengeId: challenge.id, nonce, action, expiresAt: challenge.expiresAt };
  });

export const getMyToday = (ctx) =>
  withTenantContext(ctx, async () => {
    const settings = await loadSettings(ctx);
    const now = await repo.serverNow();
    const today = localParts(now, settings.timezone).date;
    const records = await repo.listOwn(ctx.instituteId, ctx.memberId, today, today);
    const openRows = await repo.paginate(ctx.instituteId, {
      from: '2000-01-01',
      to: today,
      memberId: ctx.memberId,
      openOnly: true,
      limit: 1,
    });
    return {
      settings: staffView(settings),
      serverTime: now,
      today,
      open: openRows.items[0] ?? null,
      records,
    };
  });

// Check-in / check-out ---------------------------------------------------------------------------

const verifyLocation = (settings, { latitude, longitude, accuracyM }) => {
  if (accuracyM > settings.maxGpsAccuracyMeters) {
    throw fail(
      422,
      ERROR_CODES.GPS_ACCURACY_TOO_LOW,
      `Your location is only accurate to ${Math.round(accuracyM)} m; ${settings.maxGpsAccuracyMeters} m or better is needed. Move to an open area and try again.`,
      { accuracyM, maxGpsAccuracyMeters: settings.maxGpsAccuracyMeters },
    );
  }
  const distanceM = haversineMeters(settings.latitude, settings.longitude, latitude, longitude);
  if (distanceM > settings.allowedRadiusMeters) {
    throw fail(
      422,
      ERROR_CODES.OUTSIDE_GEOFENCE,
      `You are about ${distanceM} m from the institute; check-in is allowed within ${settings.allowedRadiusMeters} m.`,
      { distanceM, allowedRadiusMeters: settings.allowedRadiusMeters },
    );
  }
  return distanceM;
};

const assertPrerequisites = async (ctx, settings, action, body) => {
  if (!isConfigured(settings)) {
    throw fail(409, ERROR_CODES.ATTENDANCE_NOT_CONFIGURED, 'Your institute has not set the attendance location yet.');
  }
  if (body.privacyNoticeVersion !== settings.privacyNoticeVersion) {
    throw fail(409, ERROR_CODES.PRIVACY_NOTICE_NOT_ACCEPTED, 'Read and accept the current privacy notice first.', {
      privacyNoticeVersion: settings.privacyNoticeVersion,
    });
  }
  const consumed = await repo.consumeChallenge(
    ctx.instituteId,
    ctx.memberId,
    action,
    body.challengeId,
    sha256(body.nonce),
  );
  if (!consumed) {
    throw fail(400, ERROR_CODES.CHALLENGE_INVALID, 'This attempt has expired. Start again to get a fresh check.');
  }
};

/**
 * Stores the selfie, runs `write`, and removes the object again if the transaction does not commit.
 * The photo is stored only after every rule has passed (inside the same transaction).
 */
const withSelfie = async (ctx, upload, kind, run) => {
  const key = buildStorageKey({ instituteId: ctx.instituteId, area: 'staff-attendance', extension: upload.extension });
  let stored = false;
  const store = async () => {
    await putObject({ key, body: upload.buffer, contentType: upload.contentType });
    stored = true;
    return key;
  };
  try {
    return await withTenantContext(ctx, () => run(store));
  } catch (err) {
    if (stored) {
      await deleteObject(key).catch(() =>
        logger.warn('Could not remove an uncommitted attendance selfie', { instituteId: ctx.instituteId, kind }),
      );
    }
    throw err;
  }
};

const assertFreshSelfie = async (ctx, upload) => {
  if (await repo.selfieUsed(ctx.instituteId, ctx.memberId, upload.sha256)) {
    throw fail(409, ERROR_CODES.DUPLICATE_SELFIE, 'This photo was used before. Take a new live photo.');
  }
};

export const checkIn = (ctx, body, upload) =>
  withSelfie(ctx, upload, 'check-in', async (store) => {
    await repo.lockMember(ctx.instituteId, ctx.memberId);
    const settings = await loadSettings(ctx);
    await assertPrerequisites(ctx, settings, 'CHECK_IN', body);
    const distanceM = verifyLocation(settings, body);
    const now = await repo.serverNow();
    const local = localParts(now, settings.timezone);
    if (!withinWindow(local.minutes, settings.checkInWindowStart, settings.checkInWindowEnd)) {
      throw fail(
        409,
        ERROR_CODES.OUTSIDE_CHECK_IN_WINDOW,
        `Check-in is open from ${settings.checkInWindowStart} to ${settings.checkInWindowEnd}.`,
      );
    }
    if (await repo.findOpen(ctx.instituteId, ctx.memberId)) {
      throw fail(409, ERROR_CODES.ALREADY_CHECKED_IN, 'You are already checked in. Check out first.');
    }
    const day = await repo.countForDate(ctx.instituteId, ctx.memberId, local.date);
    if (day.count > 0 && !settings.allowMultipleShifts) {
      throw fail(409, ERROR_CODES.ALREADY_CHECKED_IN, 'You have already checked in today.');
    }
    await assertFreshSelfie(ctx, upload);

    const flags = integrityFlags({
      accuracyM: body.accuracyM,
      maxAccuracyM: settings.maxGpsAccuracyMeters,
      distanceM,
      radiusM: settings.allowedRadiusMeters,
      mockLocation: body.mockLocation,
      capturedAt: body.capturedAt,
      now,
    });
    const record = await repo.insertCheckIn(ctx.instituteId, {
      memberId: ctx.memberId,
      attendanceDate: local.date,
      shiftNumber: day.maxShift + 1,
      at: now,
      lat: body.latitude,
      lng: body.longitude,
      accuracyM: body.accuracyM,
      distanceM,
      photoKey: await store(),
      photoSha256: upload.sha256,
      status: checkInStatus(local.minutes, settings),
      verificationStatus: flags.length ? 'FLAGGED' : 'AUTO',
      flags,
      privacyNoticeVersion: settings.privacyNoticeVersion,
    });
    await repo.insertAudit(ctx.instituteId, {
      attendanceId: record.id,
      actor: actorOf(ctx),
      action: 'CHECK_IN',
      after: { status: record.status, distanceM, accuracyM: body.accuracyM, flags },
    });
    return record;
  });

export const checkOut = (ctx, body, upload) =>
  withSelfie(ctx, upload, 'check-out', async (store) => {
    await repo.lockMember(ctx.instituteId, ctx.memberId);
    const settings = await loadSettings(ctx);
    await assertPrerequisites(ctx, settings, 'CHECK_OUT', body);
    const distanceM = verifyLocation(settings, body);
    const open = await repo.findOpen(ctx.instituteId, ctx.memberId);
    if (!open) throw fail(409, ERROR_CODES.NOT_CHECKED_IN, 'You are not checked in.');
    if (upload.sha256 === open.checkInPhotoSha256) {
      throw fail(409, ERROR_CODES.DUPLICATE_SELFIE, 'Check-out needs a new live photo, not the check-in photo.');
    }
    await assertFreshSelfie(ctx, upload);

    const now = await repo.serverNow();
    const worked = workedMinutes(new Date(open.checkInAt), now, settings.breakDurationMinutes);
    const flags = [
      ...new Set([
        ...open.integrityFlags,
        ...integrityFlags({
          accuracyM: body.accuracyM,
          maxAccuracyM: settings.maxGpsAccuracyMeters,
          distanceM,
          radiusM: settings.allowedRadiusMeters,
          mockLocation: body.mockLocation,
          capturedAt: body.capturedAt,
          now,
        }),
      ]),
    ];
    const status = finalStatus(open.status, worked, settings.halfDayThresholdMinutes);
    const record = await repo.completeCheckOut(ctx.instituteId, open.id, {
      at: now,
      lat: body.latitude,
      lng: body.longitude,
      accuracyM: body.accuracyM,
      distanceM,
      photoKey: await store(),
      photoSha256: upload.sha256,
      workedMinutes: worked,
      status,
      verificationStatus: flags.length ? 'FLAGGED' : open.verificationStatus,
      flags,
    });
    await repo.insertAudit(ctx.instituteId, {
      attendanceId: record.id,
      actor: actorOf(ctx),
      action: 'CHECK_OUT',
      before: { status: open.status },
      after: { status, workedMinutes: worked, distanceM, accuracyM: body.accuracyM, flags },
    });
    return record;
  });

// History, records, reports ------------------------------------------------------------------------

export const listMyAttendance = (ctx, { from, to }) =>
  withTenantContext(ctx, () => repo.listOwn(ctx.instituteId, ctx.memberId, from, to));

export const listRecords = (ctx, query) => withTenantContext(ctx, () => repo.paginate(ctx.instituteId, query));

export const getRecord = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const record = await repo.findById(ctx.instituteId, id);
    if (!record) throw notFound('Attendance record');
    return { ...record, history: await repo.listAudit(ctx.instituteId, id) };
  });

export const getSummary = (ctx, { from, to }) =>
  withTenantContext(ctx, async () => {
    const settings = await loadSettings(ctx);
    const today = localParts(await repo.serverNow(), settings.timezone).date;
    return { from, to, members: await repo.summary(ctx.instituteId, from, to, today) };
  });

/** Short-lived signed links to the selfies and the exact coordinates. Gated and audited. */
export const getEvidence = (ctx, id) =>
  withTenantContext(ctx, async () => {
    const record = await repo.findById(ctx.instituteId, id, { withEvidence: true });
    if (!record) throw notFound('Attendance record');
    const link = (key, label) =>
      key
        ? createDownloadUrl({ key, contentType: 'image/jpeg', fileName: `${label}-${record.attendanceDate}.jpg` })
        : null;
    const evidence = {
      attendanceId: record.id,
      purgedAt: record.evidencePurgedAt,
      checkIn: {
        photo: await link(record.checkInPhotoKey, 'check-in'),
        latitude: record.checkInLat,
        longitude: record.checkInLng,
        accuracyM: record.checkInAccuracyM,
        distanceM: record.checkInDistanceM,
      },
      checkOut: {
        photo: await link(record.checkOutPhotoKey, 'check-out'),
        latitude: record.checkOutLat,
        longitude: record.checkOutLng,
        accuracyM: record.checkOutAccuracyM,
        distanceM: record.checkOutDistanceM,
      },
    };
    await audit(ctx, 'STAFF_ATTENDANCE_EVIDENCE_VIEWED', id, { memberId: record.memberId });
    return evidence;
  });

// Corrections -------------------------------------------------------------------------------------

export const requestCorrection = (ctx, { attendanceDate, requestedCheckInAt, requestedCheckOutAt, reason }) =>
  withTenantContext(ctx, async () => {
    const settings = await loadSettings(ctx);
    const now = await repo.serverNow();
    const inAt = new Date(requestedCheckInAt);
    const outAt = requestedCheckOutAt ? new Date(requestedCheckOutAt) : null;
    if (localParts(inAt, settings.timezone).date !== attendanceDate) {
      throw fail(400, ERROR_CODES.VALIDATION_ERROR, 'The check-in time must be on the attendance date.');
    }
    if (inAt > now || (outAt && outAt > now)) {
      throw fail(400, ERROR_CODES.VALIDATION_ERROR, 'Corrections cannot be in the future.');
    }
    if (outAt && outAt <= inAt) {
      throw fail(400, ERROR_CODES.VALIDATION_ERROR, 'Check-out must be after check-in.');
    }
    const existing = await repo.findLatestForDate(ctx.instituteId, ctx.memberId, attendanceDate);
    const created = await repo.createCorrection(ctx.instituteId, {
      memberId: ctx.memberId,
      attendanceId: existing?.id ?? null,
      attendanceDate,
      requestedCheckInAt: inAt,
      requestedCheckOutAt: outAt,
      reason,
    });
    await repo.insertAudit(ctx.instituteId, {
      attendanceId: existing?.id ?? null,
      correctionId: created.id,
      actor: actorOf(ctx),
      action: 'CORRECTION_REQUESTED',
      reason,
      after: { requestedCheckInAt: inAt, requestedCheckOutAt: outAt },
    });
    return created;
  });

export const listCorrections = (ctx, query) =>
  withTenantContext(ctx, () =>
    repo.listCorrections(ctx.instituteId, {
      ...query,
      // Approvers may see everyone's requests; everyone else only their own.
      memberId: query.mine || !has(ctx, P.INSTITUTE_APPROVE_STAFF_CORRECTIONS) ? ctx.memberId : undefined,
    }),
  );

const snapshot = (r) =>
  r && {
    checkInAt: r.checkInAt,
    checkOutAt: r.checkOutAt,
    workedMinutes: r.workedMinutes,
    status: r.status,
    verificationStatus: r.verificationStatus,
  };

/** Approve or reject with a mandatory reason. Approval rewrites the times and recomputes on the server. */
export const decideCorrection = (ctx, correctionId, { decision, reason, version }) =>
  withTenantContext(ctx, async () => {
    const correction = await repo.lockCorrection(ctx.instituteId, correctionId);
    if (!correction) throw notFound('Correction request');
    if (correction.memberId === ctx.memberId) {
      throw fail(403, ERROR_CODES.FORBIDDEN, 'You cannot decide your own correction request.');
    }
    if (correction.status !== 'PENDING') {
      throw fail(
        409,
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `This request is already ${correction.status.toLowerCase()}.`,
      );
    }

    let record = null;
    let before = null;
    if (decision === 'APPROVED') {
      const settings = await loadSettings(ctx);
      await repo.lockMember(ctx.instituteId, correction.memberId);
      const inAt = new Date(correction.requestedCheckInAt);
      const outAt = correction.requestedCheckOutAt ? new Date(correction.requestedCheckOutAt) : null;
      const initial = checkInStatus(localParts(inAt, settings.timezone).minutes, settings);
      const worked = outAt ? workedMinutes(inAt, outAt, settings.breakDurationMinutes) : null;
      const status = outAt ? finalStatus(initial, worked, settings.halfDayThresholdMinutes) : initial;
      const existing = await repo.findLatestForDate(ctx.instituteId, correction.memberId, correction.attendanceDate);
      before = snapshot(existing);
      if (existing) {
        if (!outAt && existing.checkOutAt) {
          throw fail(
            409,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            'A correction for a completed day needs a check-out time.',
          );
        }
        record = await repo.applyCorrectedTimes(ctx.instituteId, existing.id, {
          checkInAt: inAt,
          checkOutAt: outAt,
          workedMinutes: worked,
          status,
        });
      } else {
        if (!outAt && (await repo.findOpen(ctx.instituteId, correction.memberId))) {
          throw fail(409, ERROR_CODES.ALREADY_CHECKED_IN, 'This person already has an open check-in.');
        }
        record = await repo.insertCorrected(ctx.instituteId, {
          memberId: correction.memberId,
          attendanceDate: correction.attendanceDate,
          shiftNumber: 1,
          checkInAt: inAt,
          checkOutAt: outAt,
          workedMinutes: worked,
          status,
        });
      }
    }

    const decided = await repo.decideCorrection(ctx.instituteId, correctionId, {
      status: decision,
      decidedBy: ctx.memberId,
      reason,
      version,
      attendanceId: record?.id,
    });
    if (!decided) throw fail(409, ERROR_CODES.STALE_RESOURCE, 'The request changed. Reload and try again.');
    await repo.insertAudit(ctx.instituteId, {
      attendanceId: record?.id ?? correction.attendanceId,
      correctionId,
      actor: actorOf(ctx),
      action: decision === 'APPROVED' ? 'CORRECTION_APPROVED' : 'CORRECTION_REJECTED',
      reason,
      before,
      after: snapshot(record),
    });
    await audit(ctx, `STAFF_ATTENDANCE_CORRECTION_${decision}`, record?.id ?? correction.attendanceId, {
      correctionId,
      memberId: correction.memberId,
    });
    return { ...decided, record };
  });

// Retention ---------------------------------------------------------------------------------------

/**
 * Deletes selfies and exact coordinates older than the institute's retention period. The record,
 * status, times, distance and accuracy stay. Call inside the institute's transaction.
 */
export const purgeExpiredEvidence = async (instituteId) => {
  let purged = 0;
  for (const record of await repo.listExpiredEvidence(instituteId)) {
    try {
      for (const key of [record.checkInPhotoKey, record.checkOutPhotoKey].filter(Boolean)) await deleteObject(key);
    } catch {
      logger.warn('Evidence object could not be deleted; will retry', { instituteId });
      continue;
    }
    if (await repo.purgeEvidence(instituteId, record.id)) {
      await repo.insertAudit(instituteId, {
        attendanceId: record.id,
        actor: 'system:staff-attendance-retention',
        action: 'EVIDENCE_PURGED',
      });
      purged += 1;
    }
  }
  return purged;
};
