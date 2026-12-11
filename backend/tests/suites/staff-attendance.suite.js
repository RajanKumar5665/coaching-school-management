import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { query, queryOne } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { localParts } from '../../src/modules/staff-attendance/staff-attendance.helper.js';
import { purgeExpiredEvidence } from '../../src/modules/staff-attendance/staff-attendance.service.js';
import { runSeed } from '../../src/scripts/seed.js';
import { makePdf, makePng } from '../helpers/files.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

// A fictional campus. 0.0002 degrees of latitude is about 22 m; 0.01 degrees is about 1.1 km.
const BASE = { latitude: 28.6139, longitude: 77.209 };
const INSIDE = { latitude: 28.6141, longitude: 77.209 };
const OUTSIDE = { latitude: 28.6239, longitude: 77.209 };

/**
 * Phase 3A: staff GPS + live selfie attendance. Run once per database mode (SHARED and DEDICATED).
 * The check-in window is opened to 00:00-23:59 so the suite does not depend on the time of day.
 */
export const defineStaffAttendanceSuite = ({ mode }) => {
  let operatorToken;
  let schoolA;
  let schoolB;
  let teacher;
  let teacher2;
  let noticeVersion;
  const ids = {};
  let photoSeq = 0;
  // Every call gets a distinct image (and so a distinct SHA-256).
  const photo = () => {
    photoSeq += 1;
    return makePng({ width: 20 + photoSeq, height: 24 });
  };

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url)
      : provisionInstitute(operatorToken, planId, label);

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const fails = (res, status, code) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (code) expect(res.body.error.code).toBe(code);
    return res.body.error;
  };
  const routed = (school, fn) =>
    withRoutedInstituteTransaction({ instituteId: school.instituteId, actor: 'test:sa' }, fn);

  const challenge = async (client, action) =>
    ok(await call(client, 'post', '/staff-attendance/challenge').send({ action }), 201);

  const punch = async (client, action, opts = {}) => {
    const ch = opts.challenge ?? (await challenge(client, action === 'check-in' ? 'CHECK_IN' : 'CHECK_OUT'));
    const where = opts.where ?? INSIDE;
    const fields = {
      challengeId: ch.challengeId,
      nonce: opts.nonce ?? ch.nonce,
      latitude: where.latitude,
      longitude: where.longitude,
      accuracyM: opts.accuracyM ?? 10,
      privacyNoticeVersion: opts.privacyNoticeVersion ?? noticeVersion,
      mockLocation: opts.mockLocation ?? false,
      capturedAt: new Date().toISOString(),
    };
    let req = call(client, 'post', `/staff-attendance/${action}`);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, String(v));
    const file = opts.file ?? photo();
    return req.attach('photo', file, { filename: 'selfie.png', contentType: 'image/png' });
  };

  const newTeacher = async (label) => {
    const email = `sa-${label}-${randomUUID().slice(0, 8)}@example.com`;
    const created = ok(
      await call(schoolA, 'post', '/teachers').send({ fullName: `Fictional ${label} Teacher`, email }),
      201,
    );
    return { instituteId: schoolA.instituteId, token: await tenantLogin(email), memberId: created.memberId };
  };

  const settingsOf = async (client) => ok(await call(client, 'get', '/staff-attendance/settings'));
  const today = () => localParts(new Date(), 'Asia/Kolkata').date;

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    schoolA = await provision(plans.GROWTH.id, 'staffa', env.DEDICATED_MIGRATION_DATABASE_URL);
    schoolB = await provision(plans.GROWTH.id, 'staffb', env.DEDICATED_MIGRATION_DATABASE_URL_2);
    teacher = await newTeacher('one');
    teacher2 = await newTeacher('two');
  });

  afterAll(disconnectDatabase);

  describe(`staff attendance settings (${mode})`, () => {
    it('starts unconfigured and refuses challenges until the owner sets a location', async () => {
      const s = await settingsOf(schoolA);
      expect(s.configured).toBe(false);
      expect(s.privacyNoticeVersion).toBe(1);
      fails(
        await call(teacher, 'post', '/staff-attendance/challenge').send({ action: 'CHECK_IN' }),
        409,
        'ATTENDANCE_NOT_CONFIGURED',
      );
    });

    it('validates settings and lets only the owner change them', async () => {
      const s = await settingsOf(schoolA);
      fails(
        await call(teacher, 'put', '/staff-attendance/settings').send({ version: s.version, allowedRadiusMeters: 50 }),
        403,
      );
      // Latitude without longitude, radius out of range, bad time format.
      fails(await call(schoolA, 'put', '/staff-attendance/settings').send({ version: s.version, latitude: 1 }), 400);
      fails(
        await call(schoolA, 'put', '/staff-attendance/settings').send({ version: s.version, allowedRadiusMeters: 1 }),
        400,
      );
      fails(
        await call(schoolA, 'put', '/staff-attendance/settings').send({ version: s.version, workingStartTime: '9am' }),
        400,
      );
      fails(
        await call(schoolA, 'put', '/staff-attendance/settings').send({
          version: s.version,
          checkInWindowStart: '11:00',
          checkInWindowEnd: '10:00',
        }),
        400,
      );
    });

    it('saves the location with optimistic locking and bumps the notice version when the text changes', async () => {
      const s = await settingsOf(schoolA);
      const saved = ok(
        await call(schoolA, 'put', '/staff-attendance/settings').send({
          version: s.version,
          ...BASE,
          allowedRadiusMeters: 100,
          maxGpsAccuracyMeters: 50,
          workingStartTime: '00:00',
          workingEndTime: '23:59',
          checkInWindowStart: '00:00',
          checkInWindowEnd: '23:59',
          lateThresholdMinutes: 0,
          halfDayThresholdMinutes: 60,
          breakDurationMinutes: 0,
          privacyNoticeText: 'Fictional notice: we record your location and a selfie at check-in and check-out.',
        }),
      );
      expect(saved).toMatchObject({ configured: true, latitude: BASE.latitude, privacyNoticeVersion: 2 });
      noticeVersion = saved.privacyNoticeVersion;
      fails(
        await call(schoolA, 'put', '/staff-attendance/settings').send({ version: s.version, allowedRadiusMeters: 90 }),
        409,
        'STALE_RESOURCE',
      );
    });

    it('never shows the exact workplace coordinates to staff', async () => {
      const s = await settingsOf(teacher);
      expect(s.configured).toBe(true);
      expect(s).not.toHaveProperty('latitude');
      expect(s).not.toHaveProperty('longitude');
      expect(s.privacyNoticeVersion).toBe(noticeVersion);
    });
  });

  describe(`check-in and check-out (${mode})`, () => {
    it('requires the current privacy notice to be accepted', async () => {
      const err = fails(
        await punch(teacher, 'check-in', { privacyNoticeVersion: 1 }),
        409,
        'PRIVACY_NOTICE_NOT_ACCEPTED',
      );
      expect(err.details.privacyNoticeVersion).toBe(noticeVersion);
    });

    it('rejects poor GPS accuracy and locations outside the geofence', async () => {
      fails(await punch(teacher, 'check-in', { accuracyM: 80 }), 422, 'GPS_ACCURACY_TOO_LOW');
      const err = fails(await punch(teacher, 'check-in', { where: OUTSIDE }), 422, 'OUTSIDE_GEOFENCE');
      expect(err.details.distanceM).toBeGreaterThan(1000);
    });

    it('rejects a wrong nonce, a challenge for the other action and an expired challenge', async () => {
      const ch = await challenge(teacher, 'CHECK_IN');
      fails(await punch(teacher, 'check-in', { challenge: ch, nonce: 'x'.repeat(32) }), 400, 'CHALLENGE_INVALID');
      const outCh = await challenge(teacher, 'CHECK_OUT');
      fails(await punch(teacher, 'check-in', { challenge: outCh }), 400, 'CHALLENGE_INVALID');
      const old = await challenge(teacher, 'CHECK_IN');
      await routed(schoolA, () =>
        query(
          `UPDATE edu.staff_attendance_challenges
              SET created_at = now() - interval '5 minutes', expires_at = now() - interval '3 minutes'
            WHERE id = $1`,
          [old.challengeId],
        ),
      );
      fails(await punch(teacher, 'check-in', { challenge: old }), 400, 'CHALLENGE_INVALID');
      // Another member cannot use someone else's challenge.
      const mine = await challenge(teacher, 'CHECK_IN');
      fails(await punch(teacher2, 'check-in', { challenge: mine }), 400, 'CHALLENGE_INVALID');
    });

    it('accepts only image selfies', async () => {
      fails(await punch(teacher, 'check-in', { file: makePdf() }), 415);
    });

    it('checks in with server time and status, flags client signals and hides evidence', async () => {
      const ch = await challenge(teacher, 'CHECK_IN');
      const rec = ok(await punch(teacher, 'check-in', { challenge: ch, mockLocation: true }), 201);
      expect(rec).toMatchObject({
        attendanceDate: today(),
        shiftNumber: 1,
        checkOutAt: null,
        verificationStatus: 'FLAGGED',
        hasEvidence: true,
      });
      expect(rec.integrityFlags).toContain('CLIENT_REPORTED_MOCK_LOCATION');
      expect(rec.checkInDistanceM).toBeLessThan(30);
      // Working start 00:00 with no grace: any check-in after midnight is late.
      expect(rec.status).toBe(localParts(new Date(rec.checkInAt), 'Asia/Kolkata').minutes > 0 ? 'LATE' : 'PRESENT');
      for (const hidden of ['checkInLat', 'checkInLng', 'checkInPhotoKey', 'checkInPhotoSha256']) {
        expect(rec).not.toHaveProperty(hidden);
      }
      ids.record = rec;
      // The same challenge cannot be used twice.
      fails(await punch(teacher, 'check-in', { challenge: ch }), 400, 'CHALLENGE_INVALID');
    });

    it('refuses a second open check-in', async () => {
      fails(await punch(teacher, 'check-in'), 409, 'ALREADY_CHECKED_IN');
      const t = ok(await call(teacher, 'get', '/staff-attendance/me/today'));
      expect(t.open.id).toBe(ids.record.id);
      expect(t.today).toBe(today());
    });

    it('refuses the check-in photo again at check-out, then computes worked minutes and half day', async () => {
      const first = photo();
      const t2 = ok(await punch(teacher2, 'check-in', { file: first }), 201);
      fails(await punch(teacher2, 'check-out', { file: first }), 409, 'DUPLICATE_SELFIE');
      const out = ok(await punch(teacher2, 'check-out'));
      expect(out.id).toBe(t2.id);
      expect(out.workedMinutes).toBe(0);
      expect(out.status).toBe('HALF_DAY');
      expect(new Date(out.checkOutAt).getTime()).toBeGreaterThan(new Date(out.checkInAt).getTime());
      ids.record2 = out;

      fails(await punch(teacher2, 'check-out'), 409, 'NOT_CHECKED_IN');
      // One shift a day unless multiple shifts are allowed; a used photo is refused for a later shift too.
      fails(await punch(teacher2, 'check-in'), 409, 'ALREADY_CHECKED_IN');
    });

    it('lets exactly one of two simultaneous check-ins win', async () => {
      const racer = await newTeacher('race');
      const [a, b] = await Promise.all([challenge(racer, 'CHECK_IN'), challenge(racer, 'CHECK_IN')]);
      const results = await Promise.all([
        punch(racer, 'check-in', { challenge: a }),
        punch(racer, 'check-in', { challenge: b }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409).body.error.code).toBe('ALREADY_CHECKED_IN');
      const n = await routed(schoolA, () =>
        queryOne(`SELECT count(*)::int AS n FROM edu.staff_attendance WHERE institute_id = $1 AND member_id = $2`, [
          schoolA.instituteId,
          racer.memberId,
        ]),
      );
      expect(n.n).toBe(1);
    });

    it('shows staff their own history only', async () => {
      const mine = ok(await call(teacher, 'get', `/staff-attendance/me?from=${today()}&to=${today()}`));
      expect(mine.map((r) => r.id)).toEqual([ids.record.id]);
      fails(await call(teacher, 'get', `/staff-attendance/records?from=${today()}&to=${today()}`), 403);
      fails(await call(teacher, 'get', `/staff-attendance/summary?from=${today()}&to=${today()}`), 403);
    });
  });

  describe(`records, evidence and reports (${mode})`, () => {
    it('lists records and a summary for the owner', async () => {
      const page = ok(await call(schoolA, 'get', `/staff-attendance/records?from=${today()}&to=${today()}`));
      expect(page.length).toBeGreaterThanOrEqual(3);
      expect(page[0]).not.toHaveProperty('checkInPhotoKey');
      const flagged = ok(
        await call(schoolA, 'get', `/staff-attendance/records?from=${today()}&to=${today()}&flagged=true`),
      );
      expect(flagged.map((r) => r.id)).toContain(ids.record.id);
      const summary = ok(await call(schoolA, 'get', `/staff-attendance/summary?from=${today()}&to=${today()}`));
      const row = summary.members.find((m) => m.memberId === teacher2.memberId);
      expect(row).toMatchObject({ halfDays: 1 });
      fails(await call(schoolA, 'get', `/staff-attendance/summary?from=2026-01-01&to=2027-06-01`), 400);
    });

    it('gives signed evidence links only to permitted users, and audits each view', async () => {
      fails(await call(teacher, 'get', `/staff-attendance/records/${ids.record.id}/evidence`), 403);
      const ev = ok(await call(schoolA, 'get', `/staff-attendance/records/${ids.record2.id}/evidence`));
      expect(ev.checkIn.latitude).toBeCloseTo(INSIDE.latitude, 6);
      expect(ev.checkIn.photo.url).toMatch(/^\/api\/v1\/files\//);
      expect(ev.checkOut.photo.url).not.toBe(ev.checkIn.photo.url);
      const file = await request(app).get(ev.checkIn.photo.url).buffer(true);
      expect(file.status).toBe(200);
      // Tampered link is refused.
      expect((await request(app).get(`${ev.checkIn.photo.url}x`)).status).toBeGreaterThanOrEqual(400);

      const audited = await routed(schoolA, () =>
        queryOne(
          `SELECT count(*)::int AS n FROM edu.audit_logs
            WHERE institute_id = $1 AND action = 'STAFF_ATTENDANCE_EVIDENCE_VIEWED' AND resource_id = $2`,
          [schoolA.instituteId, ids.record2.id],
        ),
      );
      expect(audited.n).toBe(1);
    });

    it('records each event in the append-only attendance audit log', async () => {
      const detail = ok(await call(schoolA, 'get', `/staff-attendance/records/${ids.record2.id}`));
      expect(detail.history.map((h) => h.action)).toEqual(['CHECK_IN', 'CHECK_OUT']);
      await expect(
        routed(schoolA, () =>
          query(`UPDATE edu.attendance_audit_logs SET reason = 'tampered' WHERE attendance_id = $1`, [ids.record2.id]),
        ),
      ).rejects.toThrow();
      await expect(
        routed(schoolA, () =>
          query(`DELETE FROM edu.attendance_audit_logs WHERE attendance_id = $1`, [ids.record2.id]),
        ),
      ).rejects.toThrow();
    });
  });

  describe(`corrections (${mode})`, () => {
    const midnight = () => new Date(`${today()}T00:00:00+05:30`);

    it('validates correction requests', async () => {
      const inAt = new Date(midnight().getTime() + 60_000);
      fails(
        await call(teacher, 'post', '/staff-attendance/corrections').send({
          attendanceDate: today(),
          requestedCheckInAt: new Date(Date.now() + 3_600_000).toISOString(),
          reason: 'Future time',
        }),
        400,
      );
      fails(
        await call(teacher, 'post', '/staff-attendance/corrections').send({
          attendanceDate: '2026-01-05',
          requestedCheckInAt: inAt.toISOString(),
          reason: 'Wrong day',
        }),
        400,
      );
      fails(
        await call(teacher, 'post', '/staff-attendance/corrections').send({
          attendanceDate: today(),
          requestedCheckInAt: inAt.toISOString(),
          requestedCheckOutAt: inAt.toISOString(),
          reason: 'Zero length',
        }),
        400,
      );
    });

    it('lets an approver correct times; the server recomputes and audits it', async () => {
      const inAt = new Date(midnight().getTime() + 60_000);
      const outAt = new Date(Math.min(Date.now() - 60_000, inAt.getTime() + 8 * 3_600_000));
      const req = ok(
        await call(teacher, 'post', '/staff-attendance/corrections').send({
          attendanceDate: today(),
          requestedCheckInAt: inAt.toISOString(),
          requestedCheckOutAt: outAt.toISOString(),
          reason: 'Forgot to check out',
        }),
        201,
      );
      expect(req.status).toBe('PENDING');

      // Staff see only their own requests and cannot decide.
      const theirs = ok(await call(teacher2, 'get', '/staff-attendance/corrections'));
      expect(theirs.map((c) => c.id)).not.toContain(req.id);
      fails(
        await call(teacher, 'post', `/staff-attendance/corrections/${req.id}/decision`).send({
          decision: 'APPROVED',
          reason: 'Self approval',
          version: req.version,
        }),
        403,
      );
      fails(
        await call(schoolA, 'post', `/staff-attendance/corrections/${req.id}/decision`).send({
          decision: 'APPROVED',
          version: req.version,
        }),
        400,
      );
      fails(
        await call(schoolA, 'post', `/staff-attendance/corrections/${req.id}/decision`).send({
          decision: 'APPROVED',
          reason: 'Stale',
          version: req.version + 5,
        }),
        409,
        'STALE_RESOURCE',
      );

      const decided = ok(
        await call(schoolA, 'post', `/staff-attendance/corrections/${req.id}/decision`).send({
          decision: 'APPROVED',
          reason: 'Confirmed with the front desk',
          version: req.version,
        }),
      );
      expect(decided.status).toBe('APPROVED');
      expect(decided.record.id).toBe(ids.record.id);
      expect(decided.record.verificationStatus).toBe('CORRECTED');
      const expected = Math.floor((outAt.getTime() - inAt.getTime()) / 60_000);
      expect(decided.record.workedMinutes).toBe(Math.min(1440, expected));
      expect(decided.record.status).toBe(expected < 60 ? 'HALF_DAY' : 'LATE');

      fails(
        await call(schoolA, 'post', `/staff-attendance/corrections/${req.id}/decision`).send({
          decision: 'REJECTED',
          reason: 'Again',
          version: decided.version,
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );

      const detail = ok(await call(schoolA, 'get', `/staff-attendance/records/${ids.record.id}`));
      const actions = detail.history.map((h) => h.action);
      expect(actions).toEqual(['CHECK_IN', 'CORRECTION_REQUESTED', 'CORRECTION_APPROVED']);
      const approval = detail.history.at(-1);
      expect(approval.reason).toBe('Confirmed with the front desk');
      expect(approval.before.checkOutAt).toBeNull();
      expect(approval.after.verificationStatus).toBe('CORRECTED');
    });

    it('creates a corrected record for a day with no check-in, and rejections change nothing', async () => {
      const yesterday = localParts(new Date(Date.now() - 86_400_000), 'Asia/Kolkata').date;
      const base = new Date(`${yesterday}T09:00:00+05:30`);
      const make = async (reason) =>
        ok(
          await call(teacher2, 'post', '/staff-attendance/corrections').send({
            attendanceDate: yesterday,
            requestedCheckInAt: base.toISOString(),
            requestedCheckOutAt: new Date(base.getTime() + 8 * 3_600_000).toISOString(),
            reason,
          }),
          201,
        );
      const rejected = await make('Phone was off');
      const r = ok(
        await call(schoolA, 'post', `/staff-attendance/corrections/${rejected.id}/decision`).send({
          decision: 'REJECTED',
          reason: 'No evidence',
          version: rejected.version,
        }),
      );
      expect(r).toMatchObject({ status: 'REJECTED', record: null });

      const approved = await make('Phone was off, front desk saw me');
      const a = ok(
        await call(schoolA, 'post', `/staff-attendance/corrections/${approved.id}/decision`).send({
          decision: 'APPROVED',
          reason: 'Front desk confirmed',
          version: approved.version,
        }),
      );
      expect(a.record).toMatchObject({
        attendanceDate: yesterday,
        workedMinutes: 480,
        status: 'LATE',
        verificationStatus: 'CORRECTED',
        hasEvidence: false,
      });
    });
  });

  describe(`tenant isolation and retention (${mode})`, () => {
    it('keeps records, evidence and corrections inside their institute', async () => {
      fails(await call(schoolB, 'get', `/staff-attendance/records/${ids.record.id}`), 404);
      fails(await call(schoolB, 'get', `/staff-attendance/records/${ids.record.id}/evidence`), 404);
      const corrections = ok(await call(schoolA, 'get', '/staff-attendance/corrections'));
      const someId = corrections[0].id;
      fails(
        await call(schoolB, 'post', `/staff-attendance/corrections/${someId}/decision`).send({
          decision: 'REJECTED',
          reason: 'Cross tenant',
          version: 1,
        }),
        404,
      );
      const page = ok(await call(schoolB, 'get', `/staff-attendance/records?from=${today()}&to=${today()}`));
      expect(page).toEqual([]);
      // A school A token cannot act for school B.
      const res = await call(
        { token: teacher.token, instituteId: schoolB.instituteId },
        'get',
        '/staff-attendance/me/today',
      );
      expect([401, 403]).toContain(res.status);
      // Row-level security: school B's context sees none of school A's rows.
      const seen = await routed(schoolB, () =>
        queryOne(`SELECT count(*)::int AS n FROM edu.staff_attendance WHERE institute_id = $1`, [schoolA.instituteId]),
      );
      expect(seen.n).toBe(0);
    });

    it('purges selfies and exact coordinates after the retention period but keeps the record', async () => {
      await routed(schoolA, () =>
        query(
          `UPDATE edu.staff_attendance
              SET check_in_at = check_in_at - interval '400 days'
            WHERE id = $1`,
          [ids.record2.id],
        ),
      );
      const purged = await routed(schoolA, () => purgeExpiredEvidence(schoolA.instituteId));
      expect(purged).toBe(1);
      const ev = ok(await call(schoolA, 'get', `/staff-attendance/records/${ids.record2.id}/evidence`));
      expect(ev.purgedAt).not.toBeNull();
      expect(ev.checkIn).toMatchObject({ photo: null, latitude: null, longitude: null });
      expect(ev.checkIn.distanceM).toBeLessThan(30);
      const detail = ok(await call(schoolA, 'get', `/staff-attendance/records/${ids.record2.id}`));
      expect(detail.history.at(-1).action).toBe('EVIDENCE_PURGED');
      expect(await routed(schoolA, () => purgeExpiredEvidence(schoolA.instituteId))).toBe(0);
    });
  });
};
