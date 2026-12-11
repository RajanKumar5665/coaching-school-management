-- platform/0013_audit_log_partitions.sql  (main database only)
-- audit_logs becomes a monthly RANGE-partitioned, insert-only table (IMPLEMENTATION_PLAN Phase 1).
-- Retention later drops whole partitions instead of deleting rows.

ALTER TABLE edu.audit_logs RENAME TO audit_logs_legacy;
ALTER INDEX edu.idx_audit_logs_institute RENAME TO idx_audit_logs_legacy_institute;
ALTER INDEX edu.idx_audit_logs_actor RENAME TO idx_audit_logs_legacy_actor;
ALTER TABLE edu.audit_logs_legacy RENAME CONSTRAINT audit_logs_pkey TO audit_logs_legacy_pkey;

CREATE TABLE edu.audit_logs (
  id            UUID NOT NULL DEFAULT gen_random_uuid(),
  institute_id  UUID REFERENCES edu.institutes(id) ON DELETE SET NULL,
  actor         TEXT NOT NULL,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT,
  ip_address    INET,
  user_agent    TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_audit_logs_institute ON edu.audit_logs (institute_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor ON edu.audit_logs (actor, created_at DESC);

CREATE TABLE edu.audit_logs_default PARTITION OF edu.audit_logs DEFAULT;

-- Creates the partition for the month containing p_month. Owner-only (never granted to runtime
-- roles); run by migrations and by `npm run maintenance:audit-partitions`.
CREATE OR REPLACE FUNCTION edu.create_audit_log_partition(p_month DATE)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_start DATE := date_trunc('month', p_month)::date;
  v_end DATE := (date_trunc('month', p_month) + interval '1 month')::date;
  v_name TEXT := format('audit_logs_y%sm%s', to_char(v_start, 'YYYY'), to_char(v_start, 'MM'));
BEGIN
  IF to_regclass('edu.' || v_name) IS NULL THEN
    EXECUTE format('CREATE TABLE edu.%I PARTITION OF edu.audit_logs FOR VALUES FROM (%L) TO (%L)', v_name, v_start, v_end);
  END IF;
  RETURN v_name;
END;
$$;
REVOKE ALL ON FUNCTION edu.create_audit_log_partition(DATE) FROM PUBLIC;

DO $$
DECLARE
  v_month DATE := date_trunc('month', LEAST(now(), COALESCE((SELECT min(created_at) FROM edu.audit_logs_legacy), now())))::date;
  v_last DATE := (date_trunc('month', now()) + interval '12 months')::date;
BEGIN
  WHILE v_month <= v_last LOOP
    PERFORM edu.create_audit_log_partition(v_month);
    v_month := (v_month + interval '1 month')::date;
  END LOOP;
END
$$;

-- Copy history (actor context satisfies the require-actor trigger added below; copy happens first).
INSERT INTO edu.audit_logs (id, institute_id, actor, action, resource_type, resource_id, ip_address, user_agent, metadata, created_at)
SELECT id, institute_id, actor, action, resource_type, resource_id, ip_address, user_agent, metadata, created_at
FROM edu.audit_logs_legacy;

DROP TABLE edu.audit_logs_legacy;

CREATE TRIGGER trg_audit_logs_require_actor
  BEFORE INSERT ON edu.audit_logs
  FOR EACH ROW EXECUTE FUNCTION edu.require_actor_context();

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON edu.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION edu.forbid_mutation();

GRANT SELECT, INSERT ON edu.audit_logs TO edu_app, edu_operator;

ALTER TABLE edu.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_operator_all ON edu.audit_logs FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY audit_logs_app_tenant ON edu.audit_logs FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (
    institute_id IS NULL
    OR institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid
  );
