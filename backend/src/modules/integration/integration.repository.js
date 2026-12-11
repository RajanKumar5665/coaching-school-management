import { queryOne, queryRows } from '../../database/query.js';

// Central (main database), edu_operator only. Never select the ciphertext except when a save must merge it.
const PUBLIC_COLUMNS = `id, institute_id, channel, provider, status, settings, secret_fields, version, updated_by,
  created_at, updated_at`;

const toIntegration = (row) =>
  row && {
    id: row.id,
    instituteId: row.institute_id,
    channel: row.channel,
    provider: row.provider,
    status: row.status,
    settings: row.settings,
    secretFields: row.secret_fields,
    version: row.version,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

class IntegrationRepository {
  async list(instituteId) {
    const rows = await queryRows(
      `SELECT ${PUBLIC_COLUMNS} FROM edu.institute_integrations WHERE institute_id = $1 ORDER BY channel`,
      [instituteId],
    );
    return rows.map(toIntegration);
  }

  /** Row with its ciphertext, locked for the save that follows. */
  async findForUpdate(instituteId, channel) {
    return queryOne(
      `SELECT ${PUBLIC_COLUMNS}, secret_ciphertext, secret_key_id FROM edu.institute_integrations
        WHERE institute_id = $1 AND channel = $2 FOR UPDATE`,
      [instituteId, channel],
    );
  }

  async insert({ instituteId, channel, provider, status, settings, secret, secretFields, updatedBy }) {
    return toIntegration(
      await queryOne(
        `INSERT INTO edu.institute_integrations
           (institute_id, channel, provider, status, settings, secret_ciphertext, secret_key_id, secret_fields, updated_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::text[], $9)
         RETURNING ${PUBLIC_COLUMNS}`,
        [
          instituteId,
          channel,
          provider,
          status,
          JSON.stringify(settings),
          secret?.ciphertext ?? null,
          secret?.keyId ?? null,
          secretFields,
          updatedBy,
        ],
      ),
    );
  }

  async update(id, version, { provider, status, settings, secret, secretFields, updatedBy }) {
    return toIntegration(
      await queryOne(
        `UPDATE edu.institute_integrations
            SET provider = $3, status = $4, settings = $5::jsonb, secret_ciphertext = $6, secret_key_id = $7,
                secret_fields = $8::text[], updated_by = $9, version = version + 1
          WHERE id = $1 AND version = $2
          RETURNING ${PUBLIC_COLUMNS}`,
        [
          id,
          version,
          provider,
          status,
          JSON.stringify(settings),
          secret?.ciphertext ?? null,
          secret?.keyId ?? null,
          secretFields,
          updatedBy,
        ],
      ),
    );
  }

  async instituteExists(instituteId) {
    return Boolean(
      await queryOne(`SELECT 1 AS ok FROM edu.institutes WHERE id = $1 AND deleted_at IS NULL`, [instituteId]),
    );
  }
}

export const integrationRepository = new IntegrationRepository();
