-- platform/0017_audit_log_constraint_names.sql  (main database only)
-- 0013 renamed the old audit table, which kept the default constraint names, so the new partitioned
-- edu.audit_logs got suffixed names (audit_logs_*1). Dedicated databases (tenant 0006) have the default
-- names. Renaming the parent's constraints makes the definitions identical in both modes.
DO $$
DECLARE
  v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'audit_logs_action_not_null',
    'audit_logs_actor_not_null',
    'audit_logs_created_at_not_null',
    'audit_logs_id_not_null',
    'audit_logs_institute_id_fkey',
    'audit_logs_metadata_not_null',
    'audit_logs_resource_type_not_null'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'edu.audit_logs'::regclass AND conname = v_name || '1')
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'edu.audit_logs'::regclass AND conname = v_name) THEN
      EXECUTE format('ALTER TABLE edu.audit_logs RENAME CONSTRAINT %I TO %I', v_name || '1', v_name);
    END IF;
  END LOOP;
END
$$;
