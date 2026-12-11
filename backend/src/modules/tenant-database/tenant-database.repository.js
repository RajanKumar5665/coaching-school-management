import { queryOne } from '../../database/query.js';

/**
 * SQL for routing configuration (main database) and tenant initialisation (dedicated database).
 * Functions touching encrypted columns must run under runAsRouterRole (enforced by grants).
 */
class TenantDatabaseRepository {
  // Verification references (router role) ---------------------------------------

  async insertVerification(v) {
    await queryOne(`DELETE FROM edu.database_verifications WHERE expires_at < now() - interval '1 day' RETURNING id`);
    return queryOne(
      `INSERT INTO edu.database_verifications
         (token_hash, purpose, operator_user_id, institute_id, encrypted_connection_string, key_id, database_identity,
          schema_version, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, expires_at`,
      [
        v.tokenHash,
        v.purpose,
        v.operatorId,
        v.instituteId ?? null,
        v.ciphertext,
        v.keyId,
        v.databaseIdentity,
        v.schemaVersion,
        v.expiresAt,
      ],
    );
  }

  /** Single use, operator-bound, purpose-bound and unexpired, in one statement. */
  async consumeVerification({ tokenHash, operatorId, purpose, instituteId = null }) {
    return queryOne(
      `UPDATE edu.database_verifications SET consumed_at = now()
       WHERE token_hash = $1 AND operator_user_id = $2 AND purpose = $3
         AND institute_id IS NOT DISTINCT FROM $4::uuid
         AND consumed_at IS NULL AND expires_at > now()
       RETURNING encrypted_connection_string, key_id, database_identity, schema_version`,
      [tokenHash, operatorId, purpose, instituteId],
    );
  }

  // Routing configuration ---------------------------------------------------------

  async findConfigByIdentity(databaseIdentity) {
    return queryOne(`SELECT institute_id FROM edu.institute_database_configs WHERE database_identity = $1`, [
      databaseIdentity,
    ]);
  }

  async insertDedicatedConfig({ instituteId, ciphertext, keyId, databaseIdentity, schemaVersion }) {
    return queryOne(
      `INSERT INTO edu.institute_database_configs
         (institute_id, mode, encrypted_connection_string, key_id, database_identity, schema_version, status)
       VALUES ($1, 'DEDICATED', $2, $3, $4, $5, 'PENDING_VERIFICATION')
       RETURNING id`,
      [instituteId, ciphertext, keyId, databaseIdentity, schemaVersion],
    );
  }

  async findConfigWithSecret(instituteId) {
    return queryOne(
      `SELECT mode, status, encrypted_connection_string, key_id, database_identity, credential_version
       FROM edu.institute_database_configs WHERE institute_id = $1`,
      [instituteId],
    );
  }

  /** Operator-visible columns only (the secret column is not granted to edu_operator). */
  async findConfigPublic(instituteId) {
    return queryOne(
      `SELECT mode, status, schema_version AS "schemaVersion", credential_version AS "credentialVersion",
              last_verified_at AS "lastVerifiedAt", updated_at AS "updatedAt"
       FROM edu.institute_database_configs WHERE institute_id = $1`,
      [instituteId],
    );
  }

  async updateConfigStatus(instituteId, { status, schemaVersion = null, verified = false }) {
    return queryOne(
      `UPDATE edu.institute_database_configs
       SET status = $2, schema_version = COALESCE($3, schema_version),
           last_verified_at = CASE WHEN $4 THEN now() ELSE last_verified_at END,
           version = version + 1, updated_at = now()
       WHERE institute_id = $1 RETURNING status`,
      [instituteId, status, schemaVersion, verified],
    );
  }

  /** Credential rotation: same database identity only; version bump invalidates cached pools. */
  async rotateSecret(instituteId, { ciphertext, keyId, databaseIdentity, schemaVersion }) {
    return queryOne(
      `UPDATE edu.institute_database_configs
       SET encrypted_connection_string = $2, key_id = $3, credential_version = credential_version + 1,
           schema_version = $5, status = 'ACTIVE', last_verified_at = now(), version = version + 1, updated_at = now()
       WHERE institute_id = $1 AND mode = 'DEDICATED' AND database_identity = $4
       RETURNING credential_version AS "credentialVersion"`,
      [instituteId, ciphertext, keyId, databaseIdentity, schemaVersion],
    );
  }

  // Tenant initialisation on the dedicated database (edu_operator, pinned transaction) ------------

  async claimIdentity(instituteId, databaseIdentity) {
    return queryOne(`SELECT edu.claim_database_identity($1, $2) AS bound_now`, [instituteId, databaseIdentity]);
  }

  /** Idempotent copy of the local identity anchor and defaults, keyed by the central UUIDs. */
  async initializeTenantRecords({ institute, roles, members, settings }) {
    // Role catalogue via the restricted function (runtime roles cannot write edu.roles directly).
    await queryOne(`SELECT edu.sync_role_catalog($1::jsonb) AS inserted`, [JSON.stringify(roles)]);
    await queryOne(
      `INSERT INTO edu.institutes (id, code, name, slug, type, status, email, phone, address, description, logo_url,
                                   registration_qr_version)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [
        institute.id,
        institute.code,
        institute.name,
        institute.slug,
        institute.type,
        institute.email,
        institute.phone,
        institute.address,
        institute.description,
        institute.logoUrl,
        institute.registrationQrVersion,
      ],
    );
    // Local profiles only: passwords and sessions never leave the central database.
    await queryOne(
      `INSERT INTO edu.users (id, email, phone, full_name)
       SELECT m.user_id, m.email, m.phone, m.full_name
       FROM jsonb_to_recordset($1::jsonb) AS m(user_id uuid, email text, phone text, full_name text)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [JSON.stringify(members)],
    );
    await queryOne(
      `INSERT INTO edu.institute_members (id, institute_id, user_id, role_id, status, custom_permissions)
       SELECT m.member_id, $2, m.user_id, m.role_id, m.status::edu.member_status, m.custom_permissions
       FROM jsonb_to_recordset($1::jsonb) AS m(member_id uuid, user_id uuid, role_id uuid, status text, custom_permissions jsonb)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [JSON.stringify(members), institute.id],
    );
    // The institute's first (default) branch; later branches are added from the portal or the vendor console.
    await queryOne(
      `INSERT INTO edu.branches (institute_id, code, name, branch_type, is_default, address, phone, email)
       SELECT $1, 'MAIN', 'Main branch', $2, true, left($3, 500),
              CASE WHEN $4 ~ '^[0-9+][0-9 -]{6,19}$' THEN $4 END, left($5, 254)
        WHERE NOT EXISTS (SELECT 1 FROM edu.branches WHERE institute_id = $1 AND is_default)
       RETURNING id`,
      [institute.id, institute.type, institute.address ?? null, institute.phone ?? null, institute.email ?? null],
    );
    await queryOne(
      `INSERT INTO edu.institute_settings (institute_id) VALUES ($1) ON CONFLICT (institute_id) DO NOTHING RETURNING id`,
      [institute.id],
    );
    await queryOne(
      `INSERT INTO edu.institute_attendance_settings (institute_id) VALUES ($1)
       ON CONFLICT (institute_id) DO NOTHING RETURNING id`,
      [institute.id],
    );
    await queryOne(
      `INSERT INTO edu.website_configurations (institute_id, template_key, hero_title, contact_info)
       VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (institute_id) DO NOTHING RETURNING id`,
      [institute.id, settings.templateKey, institute.name, JSON.stringify(settings.contactInfo)],
    );
  }

  /** Adds catalogue roles missing on this dedicated database (roles added after it was provisioned). */
  async syncRoleCatalog(roles) {
    return queryOne(`SELECT edu.sync_role_catalog($1::jsonb) AS inserted`, [JSON.stringify(roles)]);
  }

  async countLocalInstitutes() {
    const row = await queryOne(`SELECT COUNT(*)::int AS n FROM edu.institutes`);
    return row.n;
  }
}

export const tenantDatabaseRepository = new TenantDatabaseRepository();
