import { queryOne } from '../../database/query.js';

class InvitationRepository {
  /** Returns the open invitation for (institute, user, purpose), creating it if none exists. */
  async createOrReuse({ instituteId, userId, purpose, createdBy }) {
    const created = await queryOne(
      `INSERT INTO edu.invitations (institute_id, user_id, purpose, created_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (institute_id, user_id, purpose) WHERE consumed_at IS NULL AND revoked_at IS NULL DO NOTHING
       RETURNING id`,
      [instituteId, userId, purpose, createdBy],
    );
    if (created) return created;
    return queryOne(
      `SELECT id FROM edu.invitations
       WHERE institute_id = $1 AND user_id = $2 AND purpose = $3 AND consumed_at IS NULL AND revoked_at IS NULL`,
      [instituteId, userId, purpose],
    );
  }

  /** Writes a fresh token hash (replacing any undelivered one) and returns what the email needs. */
  async issueToken(invitationId, { tokenHash, expiresAt }) {
    return queryOne(
      `UPDATE edu.invitations i
       SET token_hash = $2, issued_at = now(), expires_at = $3
       FROM edu.users u, edu.institutes inst
       WHERE i.id = $1 AND i.consumed_at IS NULL AND i.revoked_at IS NULL
         AND u.id = i.user_id AND inst.id = i.institute_id
       RETURNING i.id, i.purpose, i.institute_id, u.email, u.phone, u.full_name, inst.name AS institute_name,
                 inst.slug::text AS institute_slug,
                 (SELECT r.code FROM edu.institute_members m JOIN edu.roles r ON r.id = m.role_id
                   WHERE m.institute_id = i.institute_id AND m.user_id = i.user_id AND m.deleted_at IS NULL
                   ORDER BY m.joined_at LIMIT 1) AS role_code`,
      [invitationId, tokenHash, expiresAt],
    );
  }

  async findOpenByTokenHash(tokenHash) {
    return queryOne(
      `SELECT id, institute_id, user_id, purpose FROM edu.invitations
       WHERE token_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
      [tokenHash],
    );
  }

  /** Single use: only one concurrent acceptance can claim the row. */
  async consume(tokenHash) {
    return queryOne(
      `UPDATE edu.invitations SET consumed_at = now()
       WHERE token_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id, institute_id, user_id, purpose`,
      [tokenHash],
    );
  }

  async findNoticeRecipient(userId, instituteId) {
    return queryOne(
      `SELECT u.email, u.full_name, i.name AS institute_name, i.slug::text AS institute_slug
       FROM edu.users u, edu.institutes i WHERE u.id = $1 AND i.id = $2`,
      [userId, instituteId],
    );
  }

  /** The open (unused, not revoked) invitation of one user in one institute. */
  async findOpenForUser(instituteId, userId) {
    return queryOne(
      `SELECT id FROM edu.invitations
       WHERE institute_id = $1 AND user_id = $2 AND consumed_at IS NULL AND revoked_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [instituteId, userId],
    );
  }

  /** Where an activated account signs in: the institute's web address and the member's role. */
  async findLanding(instituteId, userId) {
    return queryOne(
      `SELECT inst.slug::text AS institute_slug, r.code AS role_code
         FROM edu.institutes inst
         LEFT JOIN edu.institute_members m ON m.institute_id = inst.id AND m.user_id = $2 AND m.deleted_at IS NULL
         LEFT JOIN edu.roles r ON r.id = m.role_id
        WHERE inst.id = $1
        LIMIT 1`,
      [instituteId, userId],
    );
  }

  async findOpenForInstituteOwner(instituteId) {
    return queryOne(
      `SELECT id FROM edu.invitations
       WHERE institute_id = $1 AND purpose = 'OWNER_ACTIVATION' AND consumed_at IS NULL AND revoked_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [instituteId],
    );
  }
}

export const invitationRepository = new InvitationRepository();
