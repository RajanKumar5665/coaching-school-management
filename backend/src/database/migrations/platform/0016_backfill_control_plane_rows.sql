-- platform/0016_backfill_control_plane_rows.sql  (main database only)
-- Fix for 0012: its backfills read edu.institutes as the table owner, but FORCE ROW LEVEL SECURITY
-- (with no owner policy) made the owner see zero rows, so institutes created before 0012 got no routing
-- config, provisioning job or module entitlements. FORCE is lifted only inside this transaction so the
-- owner can read/write existing rows, then restored before commit. All inserts are idempotent.
-- (The same mechanism made 0013 copy zero audit rows before dropping the old table; that history is
-- not recoverable. See docs/database-migrations.md "Backfills on FORCE RLS tables".)

ALTER TABLE edu.institutes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

INSERT INTO edu.institute_database_configs (institute_id, mode, status, last_verified_at)
SELECT i.id, 'SHARED', 'ACTIVE', now()
FROM edu.institutes i
WHERE NOT EXISTS (SELECT 1 FROM edu.institute_database_configs c WHERE c.institute_id = i.id);

INSERT INTO edu.provisioning_jobs (institute_id, idempotency_key, status, current_step, completed_at)
SELECT i.id, 'legacy:' || i.id::text, 'ACTIVE', 'COMPLETED', i.created_at
FROM edu.institutes i
WHERE NOT EXISTS (SELECT 1 FROM edu.provisioning_jobs j WHERE j.institute_id = i.id);

INSERT INTO edu.institute_module_entitlements (institute_id, module_code, state)
SELECT i.id, c.code, c.default_state
FROM edu.institutes i CROSS JOIN edu.module_catalog c
ON CONFLICT (institute_id, module_code) DO NOTHING;

ALTER TABLE edu.institutes FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
