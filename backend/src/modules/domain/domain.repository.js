import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from '../../database/sql.js';
import { DOMAIN_SORTABLE } from './domain.constants.js';

export const domainMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'domain',
    'type',
    'is_primary',
    'verification_status',
    'verification_token',
    'ssl_status',
    'status',
    'created_at',
    'updated_at',
  ],
});

class DomainRepository {
  async createDomain({
    instituteId,
    domain,
    type,
    isPrimary = false,
    verificationStatus = 'PENDING',
    verificationToken = null,
    sslStatus = 'PENDING',
    status = 'ACTIVE',
  }) {
    const row = await queryOne(
      `INSERT INTO edu.institute_domains (
         institute_id, domain, type, is_primary, verification_status, verification_token, ssl_status, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [instituteId, domain, type, isPrimary, verificationStatus, verificationToken, sslStatus, status],
    );
    return domainMapper.toEntity(row);
  }

  async findById(domainId) {
    const row = await queryOne(`SELECT * FROM edu.institute_domains WHERE id = $1 LIMIT 1`, [domainId]);
    return domainMapper.toEntity(row);
  }

  async listByInstitute(instituteId) {
    const rows = await queryRows(
      `SELECT * FROM edu.institute_domains WHERE institute_id = $1 ORDER BY is_primary DESC, created_at ASC`,
      [instituteId],
    );
    return rows.map((r) => domainMapper.toEntity(r));
  }

  async paginateAll({ page, limit, sortBy, sortOrder, type, status, instituteId }) {
    const pg = normalizePagination({ page, limit });
    const conditions = [];
    const params = [];
    let idx = 1;

    if (type) {
      conditions.push(`d.type = $${idx}`);
      params.push(type);
      idx += 1;
    }
    if (status) {
      conditions.push(`d.status = $${idx}`);
      params.push(status);
      idx += 1;
    }
    if (instituteId) {
      conditions.push(`d.institute_id = $${idx}`);
      params.push(instituteId);
      idx += 1;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const order = buildOrderBy(sortBy, sortOrder, DOMAIN_SORTABLE, 'createdAt');
    params.push(pg.limit, pg.offset);

    const rows = await queryRows(
      `SELECT
         d.*,
         i.code AS institute_code,
         i.name AS institute_name,
         COUNT(*) OVER() AS _total_count
       FROM edu.institute_domains d
       JOIN edu.institutes i ON i.id = d.institute_id AND i.deleted_at IS NULL
       ${where}
       ${order}
       LIMIT $${idx} OFFSET $${idx + 1}`,
      params,
    );

    const total = rows[0]?._total_count ?? 0;
    return {
      items: rows.map((r) => ({
        ...domainMapper.toEntity(r),
        instituteCode: r.institute_code,
        instituteName: r.institute_name,
      })),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async updateDomain(domainId, { verificationStatus, sslStatus, status }) {
    const sets = ['updated_at = now()'];
    const params = [];
    let idx = 1;

    if (verificationStatus !== undefined) {
      sets.push(`verification_status = $${idx}`);
      params.push(verificationStatus);
      idx += 1;
    }
    if (sslStatus !== undefined) {
      sets.push(`ssl_status = $${idx}`);
      params.push(sslStatus);
      idx += 1;
    }
    if (status !== undefined) {
      sets.push(`status = $${idx}`);
      params.push(status);
      idx += 1;
    }

    params.push(domainId);
    const row = await queryOne(
      `UPDATE edu.institute_domains SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`,
      params,
    );
    return domainMapper.toEntity(row);
  }
}

export const domainRepository = new DomainRepository();
