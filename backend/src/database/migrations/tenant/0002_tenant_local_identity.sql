-- tenant/0002_tenant_local_identity.sql  (main + every dedicated database)
-- Local identity anchor for tenant data: institutes, local user profiles, roles and memberships,
-- using the same UUIDs as the central records (ARCHITECTURE §3/§4). On the main database these
-- tables already exist (platform stream 0001-0003) and every statement below is a no-op; on a
-- dedicated database it creates them with an identical definition, which
-- tests/tenant-schema-equivalence.test.js verifies. Passwords and refresh tokens are never copied
-- into a dedicated database; central authentication stays on the main database.

DO $$
BEGIN
  IF to_regtype('edu.institute_type') IS NULL THEN
    CREATE TYPE edu.institute_type AS ENUM ('SCHOOL', 'COACHING');
  END IF;
  IF to_regtype('edu.institute_status') IS NULL THEN
    CREATE TYPE edu.institute_status AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING');
  END IF;
  IF to_regtype('edu.member_status') IS NULL THEN
    CREATE TYPE edu.member_status AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED');
  END IF;
  IF to_regtype('edu.role_scope') IS NULL THEN
    CREATE TYPE edu.role_scope AS ENUM ('PLATFORM', 'INSTITUTE');
  END IF;
END
$$;

-- Provisioning lifecycle states (Phase 1): appended in the same order on every database.
ALTER TYPE edu.institute_status ADD VALUE IF NOT EXISTS 'PROVISIONING';
ALTER TYPE edu.institute_status ADD VALUE IF NOT EXISTS 'PROVISIONING_FAILED';

CREATE SEQUENCE IF NOT EXISTS edu.institute_code_seq START WITH 1001 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION edu.assign_institute_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    NEW.code := 'INST-' || lpad(nextval('edu.institute_code_seq')::text, 5, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS edu.users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         CITEXT,
  phone         TEXT,
  password_hash TEXT,
  google_id     TEXT,
  full_name     TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 150),
  avatar_url    TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  CONSTRAINT users_contact_required CHECK (email IS NOT NULL OR phone IS NOT NULL OR google_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_active ON edu.users (email) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_active ON edu.users (phone) WHERE phone IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_active ON edu.users (google_id) WHERE google_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  scope       edu.role_scope NOT NULL,
  description TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS edu.institutes (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                    TEXT NOT NULL UNIQUE,
  name                    TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  slug                    CITEXT NOT NULL UNIQUE,
  type                    edu.institute_type NOT NULL,
  status                  edu.institute_status NOT NULL DEFAULT 'ACTIVE',
  email                   CITEXT,
  phone                   TEXT,
  address                 TEXT,
  description             TEXT,
  logo_url                TEXT,
  registration_qr_version INTEGER NOT NULL DEFAULT 1 CHECK (registration_qr_version >= 1),
  version                 INTEGER NOT NULL DEFAULT 1,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at              TIMESTAMPTZ
);

DROP TRIGGER IF EXISTS trg_institutes_assign_code ON edu.institutes;
CREATE TRIGGER trg_institutes_assign_code
  BEFORE INSERT ON edu.institutes
  FOR EACH ROW
  EXECUTE FUNCTION edu.assign_institute_code();

CREATE TABLE IF NOT EXISTS edu.institute_members (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id       UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES edu.users(id) ON DELETE CASCADE,
  role_id            UUID NOT NULL REFERENCES edu.roles(id),
  status             edu.member_status NOT NULL DEFAULT 'ACTIVE',
  custom_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  version            INTEGER NOT NULL DEFAULT 1,
  joined_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at         TIMESTAMPTZ,
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_institute_members_unique_active
  ON edu.institute_members (institute_id, user_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_institute_members_user ON edu.institute_members (user_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_institute_members_inst_role ON edu.institute_members (institute_id, role_id) WHERE deleted_at IS NULL;

GRANT SELECT ON edu.roles TO edu_app, edu_operator;
GRANT SELECT, UPDATE ON edu.institutes TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.institutes TO edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.users TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.institute_members TO edu_app, edu_operator;

ALTER TABLE edu.institutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institutes FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_members FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institutes_operator_all') THEN
    CREATE POLICY institutes_operator_all ON edu.institutes FOR ALL TO edu_operator USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institutes_app_select') THEN
    CREATE POLICY institutes_app_select ON edu.institutes
      FOR SELECT TO edu_app
      USING (
        id = NULLIF(current_setting('app.institute_id', true), '')::uuid
        OR EXISTS (
          SELECT 1
          FROM edu.institute_members m
          WHERE m.institute_id = institutes.id
            AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
            AND m.deleted_at IS NULL
        )
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institutes_app_update') THEN
    CREATE POLICY institutes_app_update ON edu.institutes
      FOR UPDATE TO edu_app
      USING (id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
      WITH CHECK (id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institute_members_operator_all') THEN
    CREATE POLICY institute_members_operator_all ON edu.institute_members FOR ALL TO edu_operator USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institute_members_app_select') THEN
    CREATE POLICY institute_members_app_select ON edu.institute_members
      FOR SELECT TO edu_app
      USING (
        institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid
        OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'institute_members_app_write') THEN
    CREATE POLICY institute_members_app_write ON edu.institute_members
      FOR ALL TO edu_app
      USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
      WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
  END IF;
END
$$;
