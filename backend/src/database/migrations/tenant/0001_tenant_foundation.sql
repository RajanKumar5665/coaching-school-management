-- tenant/0001_tenant_foundation.sql
-- Tenant stream foundation. Applied to the main database (shared tenant store) AND to every
-- manually created dedicated database. On the main database these objects already exist from
-- the platform stream, so every statement is written to be safe there; on an empty dedicated
-- database it creates them. The migrator sets app.migration_target ('main' | 'dedicated').

CREATE SCHEMA IF NOT EXISTS edu;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

DO $$
BEGIN
  IF to_regtype('edu.paise') IS NULL THEN
    CREATE DOMAIN edu.paise AS BIGINT CHECK (VALUE >= 0);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION edu.forbid_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are insert-only and cannot be modified or deleted.', TG_TABLE_NAME
    USING ERRCODE = 'ED001';
END;
$$;

CREATE OR REPLACE FUNCTION edu.require_actor_context()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  actor_val TEXT;
BEGIN
  actor_val := NULLIF(btrim(current_setting('app.actor', true)), '');
  IF actor_val IS NULL THEN
    RAISE EXCEPTION 'Audited write on % requires app.actor context.', TG_TABLE_NAME
      USING ERRCODE = 'ED005';
  END IF;
  RETURN NEW;
END;
$$;

-- Database identity marker (ARCHITECTURE §3): exactly one row per database.
-- The main database is SHARED and can never be attached as a dedicated store. A dedicated database
-- starts unbound and is claimed once for one institute by the provisioning workflow (Phase 2).
CREATE TABLE IF NOT EXISTS edu.database_identity (
  singleton          BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  database_id        UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  mode               TEXT NOT NULL CHECK (mode IN ('SHARED', 'DEDICATED')),
  bound_institute_id UUID,
  bound_at           TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT database_identity_shared_unbound CHECK (mode = 'DEDICATED' OR bound_institute_id IS NULL),
  CONSTRAINT database_identity_bound_pair CHECK ((bound_institute_id IS NULL) = (bound_at IS NULL))
);

INSERT INTO edu.database_identity (mode)
SELECT CASE current_setting('app.migration_target', true)
         WHEN 'main' THEN 'SHARED'
         WHEN 'dedicated' THEN 'DEDICATED'
       END
ON CONFLICT (singleton) DO NOTHING;

-- Identity is write-once: mode and database_id never change, and a bound database is never rebound.
CREATE OR REPLACE FUNCTION edu.guard_database_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Database identity cannot be deleted.' USING ERRCODE = 'ED001';
  END IF;
  IF NEW.mode <> OLD.mode OR NEW.database_id <> OLD.database_id OR OLD.bound_institute_id IS NOT NULL THEN
    RAISE EXCEPTION 'Database identity is immutable once set or bound.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_database_identity_guard ON edu.database_identity;
CREATE TRIGGER trg_database_identity_guard
  BEFORE UPDATE OR DELETE ON edu.database_identity
  FOR EACH ROW EXECUTE FUNCTION edu.guard_database_identity();

GRANT USAGE ON SCHEMA edu TO edu_app, edu_operator;
GRANT SELECT ON edu.database_identity TO edu_app, edu_operator;
