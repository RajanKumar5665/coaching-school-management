import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

// Tenant store (main for SHARED, the institute's own database for DEDICATED), RLS-bound to the institute.
// Storage keys stay server-side: the mappers hide them and clients get short-lived download links.

const profileMapper = createMapper({ columns: [], hidden: ['logoStorageKey'] });
const signatureMapper = createMapper({ columns: [], hidden: ['storageKey', 'sha256'] });
const settingsMapper = createMapper({ columns: [] });

const PROFILE_FIELDS = Object.freeze({
  website: 'website',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
  address: 'address',
  city: 'city',
  state: 'state',
  pincode: 'pincode',
  establishedYear: 'established_year',
  affiliationBoard: 'affiliation_board',
  boardName: 'board_name',
  affiliationNumber: 'affiliation_number',
  recognitionNumber: 'recognition_number',
  udiseCode: 'udise_code',
  principalName: 'principal_name',
  managementName: 'management_name',
  directorName: 'director_name',
  authorizedSignatoryName: 'authorized_signatory_name',
  authorizedSignatoryDesignation: 'authorized_signatory_designation',
});

const SETTINGS_FIELDS = Object.freeze({
  numberPrefix: 'number_prefix',
  numberPadding: 'number_padding',
  includeYear: 'include_year',
  resetYearly: 'reset_yearly',
  templateKey: 'template_key',
  showLogo: 'show_logo',
  footerText: 'footer_text',
  signatureId: 'signature_id',
  stampId: 'stamp_id',
  signaturePosition: 'signature_position',
});

class InstitutionRepository {
  // Profile --------------------------------------------------------------------------------------

  async findProfile(instituteId, { includeHidden = false } = {}) {
    const row = await queryOne(`SELECT * FROM edu.institution_profiles WHERE institute_id = $1`, [instituteId]);
    return profileMapper.toEntity(row, { includeHidden });
  }

  async insertProfile(instituteId, profileType, values, updatedBy) {
    const columns = Object.values(PROFILE_FIELDS);
    const params = [instituteId, profileType, updatedBy, ...Object.keys(PROFILE_FIELDS).map((k) => values[k] ?? null)];
    return profileMapper.toEntity(
      await queryOne(
        `INSERT INTO edu.institution_profiles (institute_id, profile_type, updated_by, ${columns.join(', ')})
         VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (institute_id) DO NOTHING RETURNING *`,
        params,
      ),
    );
  }

  /** Replaces every profile field (a full form save); null when the version is stale. */
  async updateProfile(instituteId, version, values, updatedBy) {
    const keys = Object.keys(PROFILE_FIELDS);
    const params = [instituteId, version, updatedBy, ...keys.map((k) => values[k] ?? null)];
    const sets = keys.map((k, i) => `${PROFILE_FIELDS[k]} = $${i + 4}`);
    return profileMapper.toEntity(
      await queryOne(
        `UPDATE edu.institution_profiles SET ${sets.join(', ')}, updated_by = $3, version = version + 1
          WHERE institute_id = $1 AND version = $2 RETURNING *`,
        params,
      ),
    );
  }

  async setLogo(instituteId, { storageKey, contentType }, updatedBy) {
    return profileMapper.toEntity(
      await queryOne(
        `UPDATE edu.institution_profiles
            SET logo_storage_key = $2, logo_content_type = $3, updated_by = $4, version = version + 1
          WHERE institute_id = $1 RETURNING *`,
        [instituteId, storageKey, contentType, updatedBy],
      ),
    );
  }

  // Signatures and stamps -------------------------------------------------------------------------

  async listSignatures(instituteId) {
    const rows = await queryRows(
      `SELECT * FROM edu.signature_assets WHERE institute_id = $1
        ORDER BY status, kind DESC, lower(label)`,
      [instituteId],
    );
    return rows.map((row) => signatureMapper.toEntity(row));
  }

  async findSignature(instituteId, id, { includeHidden = false } = {}) {
    return signatureMapper.toEntity(
      await queryOne(`SELECT * FROM edu.signature_assets WHERE institute_id = $1 AND id = $2`, [instituteId, id]),
      { includeHidden },
    );
  }

  async createSignature(instituteId, asset) {
    return signatureMapper.toEntity(
      await queryOne(
        `INSERT INTO edu.signature_assets
           (institute_id, kind, label, signer_name, designation, storage_key, content_type, size_bytes, sha256,
            allowed_documents, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [
          instituteId,
          asset.kind,
          asset.label,
          asset.signerName,
          asset.designation,
          asset.storageKey,
          asset.contentType,
          asset.sizeBytes,
          asset.sha256,
          asset.allowedDocuments,
          asset.createdBy,
        ],
      ),
    );
  }

  async updateSignature(instituteId, id, version, changes) {
    const columns = {
      label: 'label',
      signerName: 'signer_name',
      designation: 'designation',
      allowedDocuments: 'allowed_documents',
      status: 'status',
    };
    const params = [instituteId, id, version];
    const sets = [];
    for (const [key, column] of Object.entries(columns)) {
      if (changes[key] !== undefined) {
        params.push(changes[key]);
        sets.push(`${column} = $${params.length}`);
      }
    }
    return signatureMapper.toEntity(
      await queryOne(
        `UPDATE edu.signature_assets SET ${sets.join(', ')}, version = version + 1
          WHERE institute_id = $1 AND id = $2 AND version = $3 RETURNING *`,
        params,
      ),
    );
  }

  /** Document settings that still point at this asset (archiving it would leave them without one). */
  async documentsUsingSignature(instituteId, id) {
    const rows = await queryRows(
      `SELECT document_type FROM edu.document_settings
        WHERE institute_id = $1 AND (signature_id = $2 OR stamp_id = $2) ORDER BY document_type`,
      [instituteId, id],
    );
    return rows.map((r) => r.document_type);
  }

  // Document settings -----------------------------------------------------------------------------

  async listDocumentSettings(instituteId) {
    const rows = await queryRows(`SELECT * FROM edu.document_settings WHERE institute_id = $1`, [instituteId]);
    return rows.map((row) => settingsMapper.toEntity(row));
  }

  async findDocumentSettings(instituteId, documentType) {
    return settingsMapper.toEntity(
      await queryOne(`SELECT * FROM edu.document_settings WHERE institute_id = $1 AND document_type = $2`, [
        instituteId,
        documentType,
      ]),
    );
  }

  async insertDocumentSettings(instituteId, documentType, values, updatedBy) {
    const keys = Object.keys(SETTINGS_FIELDS);
    const params = [instituteId, documentType, updatedBy, ...keys.map((k) => values[k])];
    return settingsMapper.toEntity(
      await queryOne(
        `INSERT INTO edu.document_settings (institute_id, document_type, updated_by, ${Object.values(SETTINGS_FIELDS).join(', ')})
         VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (institute_id, document_type) DO NOTHING RETURNING *`,
        params,
      ),
    );
  }

  async updateDocumentSettings(instituteId, documentType, version, values, updatedBy) {
    const keys = Object.keys(SETTINGS_FIELDS);
    const params = [instituteId, documentType, version, updatedBy, ...keys.map((k) => values[k])];
    const sets = keys.map((k, i) => `${SETTINGS_FIELDS[k]} = $${i + 5}`);
    return settingsMapper.toEntity(
      await queryOne(
        `UPDATE edu.document_settings SET ${sets.join(', ')}, updated_by = $4, version = version + 1
          WHERE institute_id = $1 AND document_type = $2 AND version = $3 RETURNING *`,
        params,
      ),
    );
  }

  // Checklist facts (tenant store) ----------------------------------------------------------------

  async setupFacts(instituteId) {
    return queryOne(
      `SELECT
         (SELECT COUNT(*)::int FROM edu.branches WHERE institute_id = $1 AND status = 'ACTIVE') AS active_branches,
         (SELECT COUNT(*)::int FROM edu.branches WHERE institute_id = $1 AND status = 'ACTIVE'
             AND (address IS NULL OR phone IS NULL)) AS incomplete_branches,
         (SELECT COUNT(*)::int FROM edu.academic_sessions
           WHERE institute_id = $1 AND is_current AND deleted_at IS NULL) AS current_sessions,
         (SELECT COUNT(*)::int FROM edu.sections s JOIN edu.standards st ON st.id = s.standard_id
           WHERE s.institute_id = $1 AND s.deleted_at IS NULL AND st.deleted_at IS NULL) AS sections,
         (SELECT COUNT(*)::int FROM edu.batches b JOIN edu.courses c ON c.id = b.course_id
           WHERE b.institute_id = $1 AND b.deleted_at IS NULL AND c.deleted_at IS NULL) AS batches,
         (SELECT COUNT(*)::int FROM edu.signature_assets
           WHERE institute_id = $1 AND status = 'ACTIVE' AND kind = 'SIGNATURE') AS signatures,
         (SELECT COUNT(*)::int FROM edu.signature_assets
           WHERE institute_id = $1 AND status = 'ACTIVE' AND kind = 'STAMP') AS stamps,
         (SELECT COALESCE(array_agg(document_type), '{}') FROM edu.document_settings WHERE institute_id = $1)
           AS configured_documents`,
      [instituteId],
    );
  }
}

export const institutionRepository = new InstitutionRepository();
