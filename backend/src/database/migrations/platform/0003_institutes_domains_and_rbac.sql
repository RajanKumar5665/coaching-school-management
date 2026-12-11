-- 0003_institutes_domains_and_rbac.sql
-- Roles, permissions, institutes root, domains, and institute memberships with composite keys & RLS.

CREATE TABLE edu.roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  scope       edu.role_scope NOT NULL,
  description TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edu.permissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL UNIQUE,
  module      TEXT NOT NULL,
  description TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edu.role_permissions (
  role_id       UUID NOT NULL REFERENCES edu.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES edu.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE edu.institutes (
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

CREATE TRIGGER trg_institutes_assign_code
  BEFORE INSERT ON edu.institutes
  FOR EACH ROW
  EXECUTE FUNCTION edu.assign_institute_code();

CREATE TABLE edu.institute_domains (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  domain              CITEXT NOT NULL UNIQUE,
  type                edu.domain_type NOT NULL,
  is_primary          BOOLEAN NOT NULL DEFAULT false,
  verification_status edu.domain_verification_status NOT NULL DEFAULT 'PENDING',
  verification_token  TEXT,
  ssl_status          edu.ssl_status NOT NULL DEFAULT 'PENDING',
  status              edu.domain_status NOT NULL DEFAULT 'ACTIVE',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id)
);

CREATE UNIQUE INDEX idx_institute_domains_primary
  ON edu.institute_domains (institute_id)
  WHERE is_primary = true;

CREATE TABLE edu.institute_members (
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

CREATE UNIQUE INDEX idx_institute_members_unique_active
  ON edu.institute_members (institute_id, user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_institute_members_user ON edu.institute_members (user_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_institute_members_inst_role ON edu.institute_members (institute_id, role_id) WHERE deleted_at IS NULL;

-- Privileges
GRANT SELECT ON edu.roles, edu.permissions, edu.role_permissions TO edu_app, edu_operator;
GRANT SELECT, UPDATE ON edu.institutes TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.institutes TO edu_operator;

GRANT SELECT, INSERT, UPDATE ON edu.institute_domains TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.institute_members TO edu_app, edu_operator;

-- Row-Level Security (FORCE RLS on all tenant-scoped tables)
ALTER TABLE edu.institutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institutes FORCE ROW LEVEL SECURITY;

CREATE POLICY institutes_operator_all ON edu.institutes
  FOR ALL TO edu_operator
  USING (true)
  WITH CHECK (true);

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

CREATE POLICY institutes_app_update ON edu.institutes
  FOR UPDATE TO edu_app
  USING (id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.institute_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_domains FORCE ROW LEVEL SECURITY;

CREATE POLICY institute_domains_operator_all ON edu.institute_domains
  FOR ALL TO edu_operator
  USING (true)
  WITH CHECK (true);

CREATE POLICY institute_domains_app_tenant ON edu.institute_domains
  FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.institute_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_members FORCE ROW LEVEL SECURITY;

CREATE POLICY institute_members_operator_all ON edu.institute_members
  FOR ALL TO edu_operator
  USING (true)
  WITH CHECK (true);

CREATE POLICY institute_members_app_select ON edu.institute_members
  FOR SELECT TO edu_app
  USING (
    institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid
    OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  );

CREATE POLICY institute_members_app_write ON edu.institute_members
  FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
