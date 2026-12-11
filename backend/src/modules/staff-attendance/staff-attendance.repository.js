import { createMapper } from '../../database/mapper.js';
import { query, queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

export const settingsMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'latitude',
    'longitude',
    'allowed_radius_meters',
    'max_gps_accuracy_meters',
    'working_start_time',
    'working_end_time',
    'check_in_window_start',
    'check_in_window_end',
    'late_threshold_minutes',
    'half_day_threshold_minutes',
    'allow_multiple_shifts',
    'break_duration_minutes',
    'evidence_retention_days',
    'privacy_notice_version',
    'privacy_notice_text',
    'timezone',
    'version',
    'created_at',
    'updated_at',
  ],
});

// Evidence (photo keys, exact coordinates) is hidden by default; only the evidence endpoint reads it.
export const recordMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'member_id',
    'attendance_date',
    'shift_number',
    'check_in_at',
    'check_in_lat',
    'check_in_lng',
    'check_in_accuracy_m',
    'check_in_distance_m',
    'check_in_photo_key',
    'check_in_photo_sha256',
    'check_out_at',
    'check_out_lat',
    'check_out_lng',
    'check_out_accuracy_m',
    'check_out_distance_m',
    'check_out_photo_key',
    'check_out_photo_sha256',
    'worked_minutes',
    'status',
    'verification_status',
    'integrity_flags',
    'privacy_notice_version',
    'evidence_purged_at',
    'version',
    'created_at',
    'updated_at',
  ],
  hidden: [
    'checkInLat',
    'checkInLng',
    'checkInPhotoKey',
    'checkInPhotoSha256',
    'checkOutLat',
    'checkOutLng',
    'checkOutPhotoKey',
    'checkOutPhotoSha256',
  ],
});

const toNumber = (v) => (v === null || v === undefined ? v : Number(v));
const toRecord = (row, opts) => {
  const r = recordMapper.toEntity(row, opts);
  if (!r) return r;
  for (const k of ['checkInAccuracyM', 'checkOutAccuracyM', 'checkInLat', 'checkInLng', 'checkOutLat', 'checkOutLng']) {
    if (k in r) r[k] = toNumber(r[k]);
  }
  r.hasEvidence = Boolean(row.check_in_photo_key || row.check_out_photo_key);
  return r;
};
const toSettings = (row) => {
  const s = settingsMapper.toEntity(row);
  if (s) {
    s.latitude = toNumber(s.latitude);
    s.longitude = toNumber(s.longitude);
  }
  return s;
};

const SETTINGS_COLUMNS = Object.freeze({
  latitude: 'latitude',
  longitude: 'longitude',
  allowedRadiusMeters: 'allowed_radius_meters',
  maxGpsAccuracyMeters: 'max_gps_accuracy_meters',
  workingStartTime: 'working_start_time',
  workingEndTime: 'working_end_time',
  checkInWindowStart: 'check_in_window_start',
  checkInWindowEnd: 'check_in_window_end',
  lateThresholdMinutes: 'late_threshold_minutes',
  halfDayThresholdMinutes: 'half_day_threshold_minutes',
  allowMultipleShifts: 'allow_multiple_shifts',
  breakDurationMinutes: 'break_duration_minutes',
  evidenceRetentionDays: 'evidence_retention_days',
  privacyNoticeText: 'privacy_notice_text',
  privacyNoticeVersion: 'privacy_notice_version',
});

const NAME_JOIN = `JOIN edu.institute_members m ON m.institute_id = a.institute_id AND m.id = a.member_id
  JOIN edu.users u ON u.id = m.user_id`;

class StaffAttendanceRepository {
  // Settings -----------------------------------------------------------------------------------
  async getSettings(instituteId, { forUpdate = false } = {}) {
    const row = await queryOne(
      `SELECT a.*, COALESCE(s.timezone, 'Asia/Kolkata') AS timezone
         FROM edu.institute_attendance_settings a
         LEFT JOIN edu.institute_settings s ON s.institute_id = a.institute_id
        WHERE a.institute_id = $1 ${forUpdate ? 'FOR UPDATE OF a' : ''}`,
      [instituteId],
    );
    return toSettings(row);
  }

  async updateSettings(instituteId, changes, version) {
    const sets = [];
    const params = [instituteId, version];
    for (const [key, col] of Object.entries(SETTINGS_COLUMNS)) {
      if (changes[key] !== undefined) {
        params.push(changes[key]);
        sets.push(`${col} = $${params.length}`);
      }
    }
    const row = await queryOne(
      `UPDATE edu.institute_attendance_settings a
          SET ${sets.join(', ')}, version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND version = $2
        RETURNING a.*, (SELECT COALESCE(s.timezone, 'Asia/Kolkata') FROM edu.institute_settings s
                         WHERE s.institute_id = a.institute_id) AS timezone`,
      params,
    );
    return toSettings(row);
  }

  // Challenges -----------------------------------------------------------------------------------
  async createChallenge(instituteId, memberId, action, nonceHash, ttlSeconds) {
    return queryOne(
      `INSERT INTO edu.staff_attendance_challenges (institute_id, member_id, action, nonce_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
       RETURNING id, action, expires_at AS "expiresAt"`,
      [instituteId, memberId, action, nonceHash, ttlSeconds],
    );
  }

  /** Marks a matching, unexpired, unused challenge as used. Returns null when it does not qualify. */
  async consumeChallenge(instituteId, memberId, action, challengeId, nonceHash) {
    return queryOne(
      `UPDATE edu.staff_attendance_challenges SET used_at = now()
        WHERE institute_id = $1 AND member_id = $2 AND action = $3 AND id = $4 AND nonce_hash = $5
          AND used_at IS NULL AND expires_at > now()
        RETURNING id`,
      [instituteId, memberId, action, challengeId, nonceHash],
    );
  }

  // Records --------------------------------------------------------------------------------------
  /** Serialises check-in/out for one staff member (transaction-scoped advisory lock). */
  async lockMember(instituteId, memberId) {
    await query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 31))`, [instituteId, memberId]);
  }

  async serverNow() {
    return (await queryOne(`SELECT now() AS now`)).now;
  }

  async findOpen(instituteId, memberId) {
    const row = await queryOne(
      `SELECT * FROM edu.staff_attendance
        WHERE institute_id = $1 AND member_id = $2 AND check_out_at IS NULL FOR UPDATE`,
      [instituteId, memberId],
    );
    return toRecord(row, { includeHidden: true });
  }

  async countForDate(instituteId, memberId, date) {
    const row = await queryOne(
      `SELECT count(*)::int AS n, COALESCE(max(shift_number), 0)::int AS max_shift FROM edu.staff_attendance
        WHERE institute_id = $1 AND member_id = $2 AND attendance_date = $3`,
      [instituteId, memberId, date],
    );
    return { count: row.n, maxShift: row.max_shift };
  }

  async selfieUsed(instituteId, memberId, sha256) {
    const row = await queryOne(
      `SELECT 1 FROM edu.staff_attendance
        WHERE institute_id = $1 AND member_id = $2 AND (check_in_photo_sha256 = $3 OR check_out_photo_sha256 = $3)
        LIMIT 1`,
      [instituteId, memberId, sha256],
    );
    return Boolean(row);
  }

  async insertCheckIn(instituteId, r) {
    const row = await queryOne(
      `INSERT INTO edu.staff_attendance
         (institute_id, member_id, attendance_date, shift_number, check_in_at, check_in_lat, check_in_lng,
          check_in_accuracy_m, check_in_distance_m, check_in_photo_key, check_in_photo_sha256, status,
          verification_status, integrity_flags, privacy_notice_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)
       RETURNING *`,
      [
        instituteId,
        r.memberId,
        r.attendanceDate,
        r.shiftNumber,
        r.at,
        r.lat,
        r.lng,
        r.accuracyM,
        r.distanceM,
        r.photoKey,
        r.photoSha256,
        r.status,
        r.verificationStatus,
        JSON.stringify(r.flags),
        r.privacyNoticeVersion,
      ],
    );
    return toRecord(row);
  }

  async completeCheckOut(instituteId, id, r) {
    const row = await queryOne(
      `UPDATE edu.staff_attendance
          SET check_out_at = $3, check_out_lat = $4, check_out_lng = $5, check_out_accuracy_m = $6,
              check_out_distance_m = $7, check_out_photo_key = $8, check_out_photo_sha256 = $9,
              worked_minutes = $10, status = $11, verification_status = $12, integrity_flags = $13::jsonb,
              version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND check_out_at IS NULL
        RETURNING *`,
      [
        instituteId,
        id,
        r.at,
        r.lat,
        r.lng,
        r.accuracyM,
        r.distanceM,
        r.photoKey,
        r.photoSha256,
        r.workedMinutes,
        r.status,
        r.verificationStatus,
        JSON.stringify(r.flags),
      ],
    );
    return toRecord(row);
  }

  async listOwn(instituteId, memberId, from, to) {
    const rows = await queryRows(
      `SELECT * FROM edu.staff_attendance
        WHERE institute_id = $1 AND member_id = $2 AND attendance_date BETWEEN $3 AND $4
        ORDER BY attendance_date DESC, shift_number DESC`,
      [instituteId, memberId, from, to],
    );
    return rows.map((r) => toRecord(r));
  }

  async findById(instituteId, id, { withEvidence = false } = {}) {
    const row = await queryOne(
      `SELECT a.*, u.full_name AS member_name FROM edu.staff_attendance a ${NAME_JOIN}
        WHERE a.institute_id = $1 AND a.id = $2`,
      [instituteId, id],
    );
    return toRecord(row, { includeHidden: withEvidence });
  }

  async paginate(instituteId, q) {
    const pg = normalizePagination(q);
    const params = [instituteId, q.from, q.to];
    const where = ['a.institute_id = $1', 'a.attendance_date BETWEEN $2 AND $3'];
    if (q.memberId) {
      params.push(q.memberId);
      where.push(`a.member_id = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`a.status = $${params.length}`);
    }
    if (q.flagged) where.push(`a.verification_status = 'FLAGGED'`);
    if (q.openOnly) where.push('a.check_out_at IS NULL');
    params.push(pg.limit, pg.offset);
    const rows = await queryRows(
      `SELECT a.*, u.full_name AS member_name, COUNT(*) OVER () AS _total_count
         FROM edu.staff_attendance a ${NAME_JOIN}
        WHERE ${where.join(' AND ')}
        ORDER BY a.attendance_date DESC, u.full_name, a.shift_number
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      items: rows.map((r) => toRecord(r)),
      pagination: buildPaginationMeta({ ...pg, total: rows[0]?._total_count ?? 0 }),
    };
  }

  /** Per-member totals for a date range, aggregated in the database. */
  async summary(instituteId, from, to, today) {
    return queryRows(
      `SELECT a.member_id AS "memberId", u.full_name AS "memberName",
              count(DISTINCT a.attendance_date)::int AS "daysPresent",
              count(*) FILTER (WHERE a.status = 'LATE')::int AS "late",
              count(*) FILTER (WHERE a.status = 'HALF_DAY')::int AS "halfDays",
              count(*) FILTER (WHERE a.check_out_at IS NULL AND a.attendance_date < $4)::int AS "missingCheckouts",
              count(*) FILTER (WHERE a.verification_status = 'FLAGGED')::int AS "flagged",
              count(*) FILTER (WHERE a.verification_status = 'CORRECTED')::int AS "corrected",
              COALESCE(sum(a.worked_minutes), 0)::int AS "workedMinutes"
         FROM edu.staff_attendance a ${NAME_JOIN}
        WHERE a.institute_id = $1 AND a.attendance_date BETWEEN $2 AND $3
        GROUP BY a.member_id, u.full_name
        ORDER BY u.full_name`,
      [instituteId, from, to, today],
    );
  }

  // Corrections ----------------------------------------------------------------------------------
  async createCorrection(instituteId, c) {
    return queryOne(
      `INSERT INTO edu.attendance_correction_requests
         (institute_id, member_id, attendance_id, attendance_date, requested_check_in_at, requested_check_out_at, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, member_id AS "memberId", attendance_id AS "attendanceId", attendance_date AS "attendanceDate",
                 requested_check_in_at AS "requestedCheckInAt", requested_check_out_at AS "requestedCheckOutAt",
                 reason, status, version, created_at AS "createdAt"`,
      [
        instituteId,
        c.memberId,
        c.attendanceId,
        c.attendanceDate,
        c.requestedCheckInAt,
        c.requestedCheckOutAt,
        c.reason,
      ],
    );
  }

  async findLatestForDate(instituteId, memberId, date) {
    const row = await queryOne(
      `SELECT * FROM edu.staff_attendance WHERE institute_id = $1 AND member_id = $2 AND attendance_date = $3
        ORDER BY shift_number DESC LIMIT 1 FOR UPDATE`,
      [instituteId, memberId, date],
    );
    return toRecord(row, { includeHidden: true });
  }

  async listCorrections(instituteId, { status, memberId, page, limit }) {
    const pg = normalizePagination({ page, limit });
    const params = [instituteId];
    const where = ['c.institute_id = $1'];
    if (status) {
      params.push(status);
      where.push(`c.status = $${params.length}`);
    }
    if (memberId) {
      params.push(memberId);
      where.push(`c.member_id = $${params.length}`);
    }
    params.push(pg.limit, pg.offset);
    const rows = await queryRows(
      `SELECT c.id, c.member_id AS "memberId", u.full_name AS "memberName", c.attendance_id AS "attendanceId",
              c.attendance_date AS "attendanceDate", c.requested_check_in_at AS "requestedCheckInAt",
              c.requested_check_out_at AS "requestedCheckOutAt", c.reason, c.status,
              c.decision_reason AS "decisionReason", c.decided_at AS "decidedAt", c.version,
              c.created_at AS "createdAt", COUNT(*) OVER () AS _total_count
         FROM edu.attendance_correction_requests c
         JOIN edu.institute_members m ON m.institute_id = c.institute_id AND m.id = c.member_id
         JOIN edu.users u ON u.id = m.user_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const total = rows[0]?._total_count ?? 0;
    for (const r of rows) delete r._total_count;
    return { items: rows, pagination: buildPaginationMeta({ ...pg, total }) };
  }

  async lockCorrection(instituteId, id) {
    return queryOne(
      `SELECT id, member_id AS "memberId", attendance_id AS "attendanceId", attendance_date AS "attendanceDate",
              requested_check_in_at AS "requestedCheckInAt", requested_check_out_at AS "requestedCheckOutAt",
              reason, status, version
         FROM edu.attendance_correction_requests WHERE institute_id = $1 AND id = $2 FOR UPDATE`,
      [instituteId, id],
    );
  }

  async decideCorrection(instituteId, id, { status, decidedBy, reason, version, attendanceId }) {
    return queryOne(
      `UPDATE edu.attendance_correction_requests
          SET status = $3, decided_by = $4, decision_reason = $5, decided_at = now(),
              attendance_id = COALESCE($7, attendance_id), version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND version = $6 AND status = 'PENDING'
        RETURNING id, status, decision_reason AS "decisionReason", decided_at AS "decidedAt", version`,
      [instituteId, id, status, decidedBy, reason, version, attendanceId ?? null],
    );
  }

  async applyCorrectedTimes(instituteId, id, { checkInAt, checkOutAt, workedMinutes, status }) {
    const row = await queryOne(
      `UPDATE edu.staff_attendance
          SET check_in_at = $3, check_out_at = $4, worked_minutes = $5, status = $6,
              verification_status = 'CORRECTED', version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2
        RETURNING *`,
      [instituteId, id, checkInAt, checkOutAt, workedMinutes, status],
    );
    return toRecord(row);
  }

  async insertCorrected(instituteId, r) {
    const row = await queryOne(
      `INSERT INTO edu.staff_attendance
         (institute_id, member_id, attendance_date, shift_number, check_in_at, check_out_at, worked_minutes,
          status, verification_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'CORRECTED')
       RETURNING *`,
      [instituteId, r.memberId, r.attendanceDate, r.shiftNumber, r.checkInAt, r.checkOutAt, r.workedMinutes, r.status],
    );
    return toRecord(row);
  }

  async insertAudit(instituteId, a) {
    return queryOne(
      `INSERT INTO edu.attendance_audit_logs
         (institute_id, attendance_id, correction_id, actor, action, reason, before_state, after_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb) RETURNING id`,
      [
        instituteId,
        a.attendanceId ?? null,
        a.correctionId ?? null,
        a.actor,
        a.action,
        a.reason ?? null,
        a.before ? JSON.stringify(a.before) : null,
        a.after ? JSON.stringify(a.after) : null,
      ],
    );
  }

  async listAudit(instituteId, attendanceId) {
    return queryRows(
      `SELECT id, actor, action, reason, before_state AS "before", after_state AS "after", created_at AS "createdAt"
         FROM edu.attendance_audit_logs WHERE institute_id = $1 AND attendance_id = $2 ORDER BY created_at`,
      [instituteId, attendanceId],
    );
  }

  // Retention ------------------------------------------------------------------------------------
  async listExpiredEvidence(instituteId, limit = 200) {
    const rows = await queryRows(
      `SELECT a.* FROM edu.staff_attendance a
         JOIN edu.institute_attendance_settings s ON s.institute_id = a.institute_id
        WHERE a.institute_id = $1 AND a.evidence_purged_at IS NULL
          AND a.check_in_at < now() - make_interval(days => s.evidence_retention_days)
        ORDER BY a.check_in_at LIMIT $2 FOR UPDATE OF a SKIP LOCKED`,
      [instituteId, limit],
    );
    return rows.map((r) => toRecord(r, { includeHidden: true }));
  }

  async purgeEvidence(instituteId, id) {
    return queryOne(
      `UPDATE edu.staff_attendance
          SET check_in_lat = NULL, check_in_lng = NULL, check_in_photo_key = NULL,
              check_out_lat = NULL, check_out_lng = NULL, check_out_photo_key = NULL,
              evidence_purged_at = now(), version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND evidence_purged_at IS NULL
        RETURNING id`,
      [instituteId, id],
    );
  }
}

export const staffAttendanceRepository = new StaffAttendanceRepository();
