-- platform/0012_identity_control_plane.sql  (main database only)
-- Phase 1 control plane: session audience + auth time, operator TOTP MFA, institute database
-- routing configs, provisioning jobs, module catalogue and entitlements, invitations, outbox.

-- ---------------------------------------------------------------------------
-- Sessions: the audience is fixed at sign-in and reused on refresh; authenticated_at drives
-- "recent re-authentication" checks; operator sessions record when MFA was verified.
-- ---------------------------------------------------------------------------
ALTER TABLE edu.user_sessions ADD COLUMN audience TEXT;
UPDATE edu.user_sessions SET audience = CASE WHEN actor_type = 'operator_user' THEN 'operator' ELSE 'institute' END;
ALTER TABLE edu.user_sessions
  ALTER COLUMN audience SET NOT NULL,
  ADD CONSTRAINT user_sessions_audience_valid CHECK (audience IN ('operator', 'institute', 'student', 'parent')),
  ADD CONSTRAINT user_sessions_audience_actor CHECK ((actor_type = 'operator_user') = (audience = 'operator')),
  ADD COLUMN authenticated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN mfa_verified_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- Operator MFA (TOTP). The secret is stored encrypted (AES-256-GCM via the key provider).
-- last_totp_step blocks reuse of an accepted code.
-- ---------------------------------------------------------------------------
ALTER TABLE edu.operator_users
  ADD COLUMN mfa_secret_encrypted TEXT,
  ADD COLUMN mfa_key_id TEXT,
  ADD COLUMN mfa_enabled_at TIMESTAMPTZ,
  ADD COLUMN mfa_last_totp_step BIGINT,
  ADD CONSTRAINT operator_users_mfa_secret_pair CHECK ((mfa_secret_encrypted IS NULL) = (mfa_key_id IS NULL)),
  ADD CONSTRAINT operator_users_mfa_enabled_needs_secret CHECK (mfa_enabled_at IS NULL OR mfa_secret_encrypted IS NOT NULL);

CREATE TABLE edu.operator_mfa_challenges (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_user_id UUID NOT NULL REFERENCES edu.operator_users(id) ON DELETE CASCADE,
  challenge_hash   TEXT NOT NULL UNIQUE CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
  attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts     INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at       TIMESTAMPTZ NOT NULL,
  consumed_at      TIMESTAMPTZ,
  ip_address       INET,
  user_agent       TEXT CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_operator_mfa_challenges_operator ON edu.operator_mfa_challenges (operator_user_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON edu.operator_mfa_challenges TO edu_operator;

-- ---------------------------------------------------------------------------
-- Institute database routing configuration (ARCHITECTURE §3). The encrypted URL column is never
-- granted to edu_operator or edu_app; a narrow routing role reads it (Phase 2).
-- ---------------------------------------------------------------------------
CREATE TYPE edu.database_mode AS ENUM ('SHARED', 'DEDICATED');
CREATE TYPE edu.database_config_status AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'UNAVAILABLE', 'INCOMPATIBLE', 'RETIRED');

CREATE TABLE edu.institute_database_configs (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id                 UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE RESTRICT,
  mode                         edu.database_mode NOT NULL,
  encrypted_connection_string  TEXT,
  key_id                       TEXT CHECK (key_id IS NULL OR char_length(key_id) BETWEEN 1 AND 200),
  database_identity            UUID,
  credential_version           INTEGER NOT NULL DEFAULT 1 CHECK (credential_version >= 1),
  schema_version               TEXT CHECK (schema_version IS NULL OR char_length(schema_version) <= 200),
  status                       edu.database_config_status NOT NULL DEFAULT 'PENDING_VERIFICATION',
  last_verified_at             TIMESTAMPTZ,
  version                      INTEGER NOT NULL DEFAULT 1,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT database_configs_mode_secret CHECK (
    (mode = 'SHARED' AND encrypted_connection_string IS NULL AND key_id IS NULL AND database_identity IS NULL)
    OR
    (mode = 'DEDICATED' AND encrypted_connection_string IS NOT NULL AND key_id IS NOT NULL AND database_identity IS NOT NULL)
  )
);
CREATE UNIQUE INDEX idx_database_configs_identity ON edu.institute_database_configs (database_identity)
  WHERE database_identity IS NOT NULL;

INSERT INTO edu.institute_database_configs (institute_id, mode, status, last_verified_at)
SELECT id, 'SHARED', 'ACTIVE', now() FROM edu.institutes;

GRANT SELECT (id, institute_id, mode, credential_version, schema_version, status, last_verified_at, version, created_at, updated_at),
      INSERT (institute_id, mode, status, last_verified_at)
  ON edu.institute_database_configs TO edu_operator;

-- ---------------------------------------------------------------------------
-- Provisioning jobs (idempotent, resumable). Existing institutes are recorded as completed.
-- ---------------------------------------------------------------------------
CREATE TYPE edu.provisioning_status AS ENUM ('PROVISIONING', 'ACTIVE', 'PROVISIONING_FAILED');

CREATE TABLE edu.provisioning_jobs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE RESTRICT,
  idempotency_key        TEXT NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  status                 edu.provisioning_status NOT NULL DEFAULT 'PROVISIONING',
  current_step           TEXT NOT NULL DEFAULT 'RESERVED' CHECK (char_length(current_step) BETWEEN 2 AND 60),
  attempts               INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  last_error_code        TEXT CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 100),
  created_by_operator_id UUID REFERENCES edu.operator_users(id),
  version                INTEGER NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at           TIMESTAMPTZ,
  CONSTRAINT provisioning_jobs_completion CHECK ((status = 'ACTIVE') = (completed_at IS NOT NULL))
);

INSERT INTO edu.provisioning_jobs (institute_id, idempotency_key, status, current_step, completed_at)
SELECT id, 'legacy:' || id::text, 'ACTIVE', 'COMPLETED', created_at FROM edu.institutes;

GRANT SELECT, INSERT, UPDATE ON edu.provisioning_jobs TO edu_operator;

-- ---------------------------------------------------------------------------
-- Module catalogue and per-institute entitlements (SRS FR18). COMING_SOON in the catalogue wins.
-- ---------------------------------------------------------------------------
CREATE TYPE edu.module_state AS ENUM ('ENABLED', 'DISABLED', 'COMING_SOON');

CREATE TABLE edu.module_catalog (
  code          TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,40}$'),
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description   TEXT CHECK (description IS NULL OR char_length(description) <= 300),
  catalog_state edu.module_state NOT NULL,
  default_state edu.module_state NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT module_catalog_default_available CHECK (catalog_state <> 'COMING_SOON' OR default_state = 'COMING_SOON')
);

INSERT INTO edu.module_catalog (code, name, description, catalog_state, default_state, sort_order) VALUES
  ('academics', 'Academics', 'Sessions, classes, sections, courses, batches and subjects', 'ENABLED', 'ENABLED', 10),
  ('teachers', 'Teachers', 'Teacher accounts, permissions, allocations, leave and salaries', 'ENABLED', 'ENABLED', 20),
  ('students', 'Students', 'Student records and parents', 'ENABLED', 'ENABLED', 30),
  ('admissions', 'Admissions', 'Admission requests and approvals', 'ENABLED', 'ENABLED', 40),
  ('student_attendance', 'Student attendance', 'Daily class and batch attendance', 'ENABLED', 'ENABLED', 50),
  ('fees', 'Fees', 'Fee structures, invoices, payments and receipts', 'ENABLED', 'ENABLED', 60),
  ('staff_attendance', 'Staff attendance', 'GPS and photo check-in/check-out', 'COMING_SOON', 'COMING_SOON', 70),
  ('website', 'Website', 'Public institute website and enquiries', 'COMING_SOON', 'COMING_SOON', 80),
  ('examinations', 'Examinations', 'Exams, attempts and results', 'COMING_SOON', 'COMING_SOON', 90),
  ('assignments', 'Assignments', 'Assignments and submissions', 'COMING_SOON', 'COMING_SOON', 100),
  ('materials', 'Study materials', 'Learning materials', 'COMING_SOON', 'COMING_SOON', 110),
  ('timetable', 'Timetable', 'Schedules and holidays', 'COMING_SOON', 'COMING_SOON', 120),
  ('notifications', 'Notifications', 'SMS, email and push alerts', 'COMING_SOON', 'COMING_SOON', 130),
  ('parent_portal', 'Parent portal', 'Linked-child access for parents', 'COMING_SOON', 'COMING_SOON', 140);

CREATE TABLE edu.institute_module_entitlements (
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  module_code            TEXT NOT NULL REFERENCES edu.module_catalog(code),
  state                  edu.module_state NOT NULL,
  updated_by_operator_id UUID REFERENCES edu.operator_users(id),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_id, module_code)
);

INSERT INTO edu.institute_module_entitlements (institute_id, module_code, state)
SELECT i.id, c.code, c.default_state FROM edu.institutes i CROSS JOIN edu.module_catalog c;

GRANT SELECT ON edu.module_catalog TO edu_app, edu_operator;
GRANT SELECT ON edu.institute_module_entitlements TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.institute_module_entitlements TO edu_operator;

ALTER TABLE edu.institute_module_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
CREATE POLICY module_entitlements_operator_all ON edu.institute_module_entitlements
  FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY module_entitlements_app_read ON edu.institute_module_entitlements
  FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- Invitations (single use, expiring). The token hash is written by the outbox dispatcher at
-- send time, so a raw token is never stored anywhere; a resend replaces an undelivered token.
-- ---------------------------------------------------------------------------
CREATE TYPE edu.invitation_purpose AS ENUM ('OWNER_ACTIVATION', 'STAFF_ACTIVATION');

CREATE TABLE edu.invitations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES edu.users(id) ON DELETE CASCADE,
  purpose      edu.invitation_purpose NOT NULL,
  token_hash   TEXT UNIQUE CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$'),
  issued_at    TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ,
  consumed_at  TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_by   TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invitations_issue_fields CHECK ((token_hash IS NULL) = (issued_at IS NULL) AND (issued_at IS NULL) = (expires_at IS NULL)),
  CONSTRAINT invitations_consumed_after_issue CHECK (consumed_at IS NULL OR token_hash IS NOT NULL)
);
CREATE UNIQUE INDEX idx_invitations_open ON edu.invitations (institute_id, user_id, purpose)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON edu.invitations TO edu_app, edu_operator;

-- ---------------------------------------------------------------------------
-- Transactional outbox: events are written in the business transaction and dispatched after commit.
-- Payloads must never carry secrets (tokens, passwords, connection strings).
-- ---------------------------------------------------------------------------
CREATE TYPE edu.outbox_status AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'DEAD');

CREATE TABLE edu.outbox_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id    UUID REFERENCES edu.institutes(id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL CHECK (event_type ~ '^[A-Z][A-Z_]{2,60}$'),
  aggregate_id    UUID NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  status          edu.outbox_status NOT NULL DEFAULT 'PENDING',
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error_code TEXT CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at    TIMESTAMPTZ,
  CONSTRAINT outbox_delivered_consistent CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL))
);
CREATE INDEX idx_outbox_due ON edu.outbox_events (next_attempt_at) WHERE status IN ('PENDING', 'FAILED');

GRANT SELECT, INSERT ON edu.outbox_events TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.outbox_events TO edu_operator;
