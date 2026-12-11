import { ERROR_CODES } from '../shared/constants/app.constants.js';
import { AppError } from '../shared/errors/app-error.js';
import { queryOne, queryRows } from './query.js';
import { buildOrderBy, buildPaginationMeta, normalizePagination } from './sql.js';

export class BaseRepository {
  constructor({
    table,
    mapper,
    tenantScoped = true,
    softDelete = false,
    versioned = false,
    sortable = { createdAt: 'created_at' },
  }) {
    this.table = table;
    this.mapper = mapper;
    this.tenantScoped = tenantScoped;
    this.softDelete = softDelete;
    this.versioned = versioned;
    this.sortable = sortable;
  }

  _requireInstituteId(instituteId) {
    if (this.tenantScoped && !instituteId) {
      throw new AppError('instituteId is required for tenant-scoped repository operations.', {
        statusCode: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        isOperational: false,
      });
    }
  }

  _baseWhere(instituteId, startIndex = 1) {
    const conditions = [];
    const params = [];
    let idx = startIndex;

    if (this.tenantScoped) {
      conditions.push(`institute_id = $${idx}`);
      params.push(instituteId);
      idx += 1;
    }
    if (this.softDelete) {
      conditions.push('deleted_at IS NULL');
    }

    return { conditions, params, nextIndex: idx };
  }

  async findById(id, instituteId = null, options = {}) {
    this._requireInstituteId(instituteId);
    const { conditions, params, nextIndex } = this._baseWhere(instituteId, 1);
    conditions.push(`id = $${nextIndex}`);
    params.push(id);

    const sql = `SELECT * FROM ${this.table} WHERE ${conditions.join(' AND ')} LIMIT 1`;
    const row = await queryOne(sql, params);
    return this.mapper.toEntity(row, options);
  }

  async create(instituteId, payload) {
    this._requireInstituteId(instituteId);
    const cols = [];
    const placeholders = [];
    const params = [];
    let idx = 1;

    if (this.tenantScoped) {
      cols.push('institute_id');
      placeholders.push(`$${idx}`);
      params.push(instituteId);
      idx += 1;
    }

    for (const [key, value] of Object.entries(payload)) {
      if (key === 'instituteId' || value === undefined) {
        continue;
      }
      const dbCol = this.mapper.toColumn(key);
      if (!dbCol) {
        continue;
      }
      cols.push(dbCol);
      placeholders.push(`$${idx}`);
      params.push(value);
      idx += 1;
    }

    const sql = `INSERT INTO ${this.table} (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
    const row = await queryOne(sql, params);
    return this.mapper.toEntity(row);
  }

  async updateById(id, instituteId, payload, expectedVersion = undefined) {
    this._requireInstituteId(instituteId);
    const sets = [];
    const params = [];
    let idx = 1;

    for (const [key, value] of Object.entries(payload)) {
      if (key === 'id' || key === 'instituteId' || key === 'version' || value === undefined) {
        continue;
      }
      const dbCol = this.mapper.toColumn(key);
      if (!dbCol) {
        continue;
      }
      sets.push(`${dbCol} = $${idx}`);
      params.push(value);
      idx += 1;
    }

    if (this.versioned) {
      sets.push('version = version + 1');
    }
    sets.push('updated_at = now()');

    const base = this._baseWhere(instituteId, idx);
    const where = [...base.conditions];
    params.push(...base.params);
    idx = base.nextIndex;

    where.push(`id = $${idx}`);
    params.push(id);
    idx += 1;

    if (this.versioned && expectedVersion !== undefined) {
      where.push(`version = $${idx}`);
      params.push(expectedVersion);
      idx += 1;
    }

    const sql = `UPDATE ${this.table} SET ${sets.join(', ')} WHERE ${where.join(' AND ')} RETURNING *`;
    const row = await queryOne(sql, params);
    if (!row && this.versioned && expectedVersion !== undefined) {
      throw new AppError('Resource was modified concurrently or does not exist.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    return this.mapper.toEntity(row);
  }

  async paginate(instituteId, { page, limit, sortBy, sortOrder, filters = {} } = {}) {
    this._requireInstituteId(instituteId);
    const pg = normalizePagination({ page, limit });
    const base = this._baseWhere(instituteId, 1);
    const conditions = [...base.conditions];
    const params = [...base.params];
    let idx = base.nextIndex;

    for (const [key, value] of Object.entries(filters)) {
      if (value === undefined || value === null || value === '') {
        continue;
      }
      const dbCol = this.mapper.toColumn(key);
      if (!dbCol) {
        continue;
      }
      conditions.push(`${dbCol} = $${idx}`);
      params.push(value);
      idx += 1;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderClause = buildOrderBy(sortBy, sortOrder, this.sortable);
    params.push(pg.limit, pg.offset);

    const sql = `
      SELECT *, COUNT(*) OVER() AS _total_count
      FROM ${this.table}
      ${whereClause}
      ${orderClause}
      LIMIT $${idx} OFFSET $${idx + 1}
    `;
    const rows = await queryRows(sql, params);
    const total = rows[0]?._total_count ?? 0;

    return {
      items: rows.map((row) => this.mapper.toEntity(row)),
      pagination: buildPaginationMeta({ page: pg.page, limit: pg.limit, total }),
    };
  }

  async softDeleteById(id, instituteId, expectedVersion = undefined) {
    this._requireInstituteId(instituteId);
    const params = [instituteId, id];
    let versionClause = '';
    if (this.versioned && expectedVersion !== undefined) {
      params.push(expectedVersion);
      versionClause = 'AND version = $3';
    }
    const row = await queryOne(
      `UPDATE ${this.table}
       SET deleted_at = now(), updated_at = now()${this.versioned ? ', version = version + 1' : ''}
       WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL ${versionClause}
       RETURNING *`,
      params,
    );
    if (!row) {
      throw new AppError('Resource was modified concurrently or does not exist.', {
        statusCode: 409,
        code: ERROR_CODES.STALE_RESOURCE,
      });
    }
    return this.mapper.toEntity(row);
  }
}
