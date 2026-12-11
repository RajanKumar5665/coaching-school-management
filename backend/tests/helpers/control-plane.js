import { queryOne } from '../../src/database/query.js';

/**
 * For fixtures that insert institutes with raw SQL (inside an operator transaction): add the rows that
 * real provisioning always creates, so every test institute is routable and has module states.
 */
export const registerSharedControlPlane = async (instituteId) => {
  await queryOne(
    `INSERT INTO edu.institute_database_configs (institute_id, mode, status, last_verified_at)
     VALUES ($1, 'SHARED', 'ACTIVE', now()) RETURNING id`,
    [instituteId],
  );
  await queryOne(
    `INSERT INTO edu.provisioning_jobs (institute_id, idempotency_key, status, current_step, completed_at)
     VALUES ($1, $2, 'ACTIVE', 'COMPLETED', now()) RETURNING id`,
    [instituteId, `fixture:${instituteId}`],
  );
  await queryOne(
    `INSERT INTO edu.institute_module_entitlements (institute_id, module_code, state)
     SELECT $1, code, default_state FROM edu.module_catalog RETURNING institute_id`,
    [instituteId],
  );
};
