import { createMapper } from '../../database/mapper.js';
import { queryOne } from '../../database/query.js';

export const operatorUserMapper = createMapper({
  columns: [
    'id',
    'email',
    'password_hash',
    'full_name',
    'is_active',
    'last_login_at',
    'mfa_secret_encrypted',
    'mfa_key_id',
    'mfa_enabled_at',
    'mfa_last_totp_step',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  // Secrets and replay counters never leave the service layer.
  hidden: ['passwordHash', 'mfaSecretEncrypted', 'mfaKeyId', 'mfaLastTotpStep', 'deletedAt'],
});

const SESSION_COLUMNS = `id, operator_user_id, token_family, audience, revoked_at, expires_at, authenticated_at, mfa_verified_at`;

class OperatorAuthRepository {
  async findByEmailForAuth(email) {
    const row = await queryOne(`SELECT * FROM edu.operator_users WHERE email = $1 AND deleted_at IS NULL LIMIT 1`, [
      email,
    ]);
    return operatorUserMapper.toEntity(row, { includeHidden: true });
  }

  async findById(id, { includeHidden = false } = {}) {
    const row = await queryOne(`SELECT * FROM edu.operator_users WHERE id = $1 AND deleted_at IS NULL LIMIT 1`, [id]);
    return operatorUserMapper.toEntity(row, { includeHidden });
  }

  async touchLastLogin(id) {
    await queryOne(`UPDATE edu.operator_users SET last_login_at = now(), updated_at = now() WHERE id = $1`, [id]);
  }

  // Sessions -------------------------------------------------------------------

  async createSession({
    operatorUserId,
    refreshTokenHash,
    tokenFamily,
    ipAddress,
    userAgent,
    expiresAt,
    authenticatedAt = null,
    mfaVerifiedAt = null,
  }) {
    return queryOne(
      `INSERT INTO edu.user_sessions (
         actor_type, audience, operator_user_id, refresh_token_hash, token_family, ip_address, user_agent, expires_at,
         authenticated_at, mfa_verified_at
       )
       VALUES ('operator_user', 'operator', $1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8)
       RETURNING ${SESSION_COLUMNS}`,
      [operatorUserId, refreshTokenHash, tokenFamily, ipAddress, userAgent, expiresAt, authenticatedAt, mfaVerifiedAt],
    );
  }

  /** Locks the session row so concurrent refreshes with one token serialise (the loser sees it revoked). */
  async lockSessionByTokenHash(refreshTokenHash) {
    return queryOne(
      `SELECT ${SESSION_COLUMNS} FROM edu.user_sessions
       WHERE actor_type = 'operator_user' AND refresh_token_hash = $1
       FOR UPDATE`,
      [refreshTokenHash],
    );
  }

  async findActiveSession(sessionId, operatorUserId) {
    return queryOne(
      `SELECT ${SESSION_COLUMNS} FROM edu.user_sessions
       WHERE id = $1 AND operator_user_id = $2 AND audience = 'operator'
         AND revoked_at IS NULL AND expires_at > now()`,
      [sessionId, operatorUserId],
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
       WHERE actor_type = 'operator_user' AND token_family = $1 AND revoked_at IS NULL`,
      [tokenFamily],
    );
  }

  async markSessionAuthenticated(sessionId, { mfa = false } = {}) {
    return queryOne(
      `UPDATE edu.user_sessions
       SET authenticated_at = now(), mfa_verified_at = CASE WHEN $2 THEN now() ELSE mfa_verified_at END, updated_at = now()
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING ${SESSION_COLUMNS}`,
      [sessionId, mfa],
    );
  }

  // MFA ------------------------------------------------------------------------

  async setPendingMfaSecret(operatorUserId, { ciphertext, keyId }) {
    return queryOne(
      `UPDATE edu.operator_users
       SET mfa_secret_encrypted = $2, mfa_key_id = $3, mfa_last_totp_step = NULL, version = version + 1, updated_at = now()
       WHERE id = $1 AND mfa_enabled_at IS NULL
       RETURNING id`,
      [operatorUserId, ciphertext, keyId],
    );
  }

  async enableMfa(operatorUserId) {
    return queryOne(
      `UPDATE edu.operator_users SET mfa_enabled_at = now(), version = version + 1, updated_at = now()
       WHERE id = $1 AND mfa_enabled_at IS NULL AND mfa_secret_encrypted IS NOT NULL
       RETURNING id`,
      [operatorUserId],
    );
  }

  /** Accepts a TOTP step only if it is newer than the last accepted one (atomic replay guard). */
  async acceptTotpStep(operatorUserId, step) {
    return queryOne(
      `UPDATE edu.operator_users SET mfa_last_totp_step = $2
       WHERE id = $1 AND (mfa_last_totp_step IS NULL OR mfa_last_totp_step < $2)
       RETURNING id`,
      [operatorUserId, step],
    );
  }

  async createMfaChallenge({ operatorUserId, challengeHash, expiresAt, ipAddress, userAgent }) {
    return queryOne(
      `INSERT INTO edu.operator_mfa_challenges (operator_user_id, challenge_hash, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, expires_at`,
      [operatorUserId, challengeHash, expiresAt, ipAddress, userAgent],
    );
  }

  /** Claim before compare: one attempt is spent in the same statement that checks validity. */
  async claimMfaChallengeAttempt(challengeHash) {
    return queryOne(
      `UPDATE edu.operator_mfa_challenges
       SET attempts = attempts + 1
       WHERE challenge_hash = $1 AND attempts < max_attempts AND expires_at > now() AND consumed_at IS NULL
       RETURNING id, operator_user_id`,
      [challengeHash],
    );
  }

  async consumeMfaChallenge(challengeId) {
    return queryOne(
      `UPDATE edu.operator_mfa_challenges SET consumed_at = now()
       WHERE id = $1 AND consumed_at IS NULL RETURNING id`,
      [challengeId],
    );
  }
}

export const operatorAuthRepository = new OperatorAuthRepository();
