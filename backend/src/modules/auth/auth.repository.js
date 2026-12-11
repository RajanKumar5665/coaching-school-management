import { queryOne, queryRows } from '../../database/query.js';

const TENANT_SESSION_COLUMNS = `id, user_id, token_family, audience, device_id, device_name, revoked_at, expires_at, authenticated_at`;

class AuthRepository {
  async createOtpChallenge({ target, channel = 'SMS', purpose, codeHash, maxAttempts, expiresAt }) {
    return queryOne(
      `INSERT INTO edu.otp_challenges (target, channel, purpose, code_hash, max_attempts, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, target, purpose, expires_at`,
      [target, channel, purpose, codeHash, maxAttempts, expiresAt],
    );
  }

  // Claim-before-compare: atomically increments attempts before returning code_hash.
  async claimOtpAttempt({ challengeId, target }) {
    return queryOne(
      `UPDATE edu.otp_challenges
       SET attempts = attempts + 1
       WHERE id = $1
         AND target = $2
         AND consumed_at IS NULL
         AND attempts < max_attempts
         AND expires_at > now()
       RETURNING id, purpose, code_hash, attempts, max_attempts`,
      [challengeId, target],
    );
  }

  async findOtpChallengeState({ challengeId, target }) {
    return queryOne(
      `SELECT id, attempts, max_attempts, expires_at, consumed_at
       FROM edu.otp_challenges
       WHERE id = $1 AND target = $2
       LIMIT 1`,
      [challengeId, target],
    );
  }

  async markOtpConsumed(challengeId) {
    return queryOne(
      `UPDATE edu.otp_challenges
       SET consumed_at = now()
       WHERE id = $1 AND consumed_at IS NULL
       RETURNING id`,
      [challengeId],
    );
  }

  async createSession({
    userId,
    audience,
    refreshTokenHash,
    tokenFamily,
    deviceId = null,
    deviceName = null,
    ipAddress = null,
    userAgent = null,
    expiresAt,
    authenticatedAt = null,
  }) {
    return queryOne(
      `INSERT INTO edu.user_sessions (
         actor_type, audience, user_id, refresh_token_hash, token_family, device_id, device_name, ip_address,
         user_agent, expires_at, authenticated_at
       )
       VALUES ('tenant_user', $1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now()))
       RETURNING ${TENANT_SESSION_COLUMNS}`,
      [
        audience,
        userId,
        refreshTokenHash,
        tokenFamily,
        deviceId,
        deviceName,
        ipAddress,
        userAgent,
        expiresAt,
        authenticatedAt,
      ],
    );
  }

  /** Locks the presented token's row so concurrent refreshes serialise; the loser sees it revoked (replay). */
  async lockSessionByTokenHash(refreshTokenHash) {
    return queryOne(
      `SELECT ${TENANT_SESSION_COLUMNS} FROM edu.user_sessions
       WHERE actor_type = 'tenant_user' AND refresh_token_hash = $1
       FOR UPDATE`,
      [refreshTokenHash],
    );
  }

  async findActiveSession(sessionId, userId, audience) {
    return queryOne(
      `SELECT ${TENANT_SESSION_COLUMNS} FROM edu.user_sessions
       WHERE id = $1 AND user_id = $2 AND audience = $3 AND actor_type = 'tenant_user'
         AND revoked_at IS NULL AND expires_at > now()`,
      [sessionId, userId, audience],
    );
  }

  async revokeSessionById(sessionId) {
    return queryOne(
      `UPDATE edu.user_sessions SET revoked_at = now(), updated_at = now()
       WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
      [sessionId],
    );
  }

  async revokeTokenFamily(tokenFamily) {
    await queryOne(
      `UPDATE edu.user_sessions SET revoked_at = now(), updated_at = now()
       WHERE actor_type = 'tenant_user' AND token_family = $1 AND revoked_at IS NULL`,
      [tokenFamily],
    );
  }

  async revokeAllUserSessions(userId) {
    await queryOne(
      `UPDATE edu.user_sessions SET revoked_at = now(), updated_at = now()
       WHERE actor_type = 'tenant_user' AND user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }

  async listActiveSessions(userId) {
    return queryRows(
      `SELECT id, device_id, device_name, ip_address, expires_at, created_at
       FROM edu.user_sessions
       WHERE actor_type = 'tenant_user' AND user_id = $1 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC`,
      [userId],
    );
  }

  async resolveInstituteMembership({ instituteId, userId }) {
    return queryOne(
      `SELECT
         m.id AS member_id,
         m.institute_id,
         m.status AS member_status,
         m.custom_permissions,
         i.status AS institute_status,
         i.code AS institute_code,
         i.name AS institute_name,
         i.type AS institute_type,
         i.slug::text AS institute_web_address,
         r.id AS role_id,
         r.code AS role_code
       FROM edu.institute_members m
       JOIN edu.institutes i ON i.id = m.institute_id AND i.deleted_at IS NULL
       JOIN edu.roles r ON r.id = m.role_id
       WHERE m.institute_id = $1 AND m.user_id = $2 AND m.deleted_at IS NULL
       LIMIT 1`,
      [instituteId, userId],
    );
  }

  async listRolePermissions(roleId) {
    const rows = await queryRows(
      `SELECT p.code
       FROM edu.role_permissions rp
       JOIN edu.permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = $1`,
      [roleId],
    );
    return rows.map((r) => r.code);
  }
}

export const authRepository = new AuthRepository();
