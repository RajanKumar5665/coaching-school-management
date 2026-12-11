import { createMapper } from '../../database/mapper.js';
import { queryOne } from '../../database/query.js';

export const auditMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'actor',
    'action',
    'resource_type',
    'resource_id',
    'ip_address',
    'user_agent',
    'metadata',
    'created_at',
  ],
});

class AuditRepository {
  async insert({
    instituteId = null,
    actor,
    action,
    resourceType,
    resourceId = null,
    ipAddress = null,
    userAgent = null,
    metadata = {},
  }) {
    const row = await queryOne(
      `INSERT INTO edu.audit_logs (
         institute_id, actor, action, resource_type, resource_id, ip_address, user_agent, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING *`,
      [instituteId, actor, action, resourceType, resourceId, ipAddress, userAgent, JSON.stringify(metadata)],
    );
    return auditMapper.toEntity(row);
  }
}

export const auditRepository = new AuditRepository();
