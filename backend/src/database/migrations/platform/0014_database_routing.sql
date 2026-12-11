-- platform/0014_database_routing.sql  (main database only)
-- Phase 2 hybrid routing: one-time verification references for dedicated connection URLs, and the
-- narrow edu_router role (created manually, like the other runtime roles) that alone may read
-- encrypted connection strings. edu_operator and edu_app never see them.

CREATE TYPE edu.database_verification_purpose AS ENUM ('ATTACH', 'ROTATE');

CREATE TABLE edu.database_verifications (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash                  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  purpose                     edu.database_verification_purpose NOT NULL,
  operator_user_id            UUID NOT NULL REFERENCES edu.operator_users(id) ON DELETE CASCADE,
  institute_id                UUID REFERENCES edu.institutes(id) ON DELETE CASCADE,
  encrypted_connection_string TEXT NOT NULL,
  key_id                      TEXT NOT NULL CHECK (char_length(key_id) BETWEEN 1 AND 200),
  database_identity           UUID NOT NULL,
  schema_version              TEXT NOT NULL CHECK (char_length(schema_version) <= 200),
  expires_at                  TIMESTAMPTZ NOT NULL,
  consumed_at                 TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT database_verifications_rotate_target CHECK ((purpose = 'ROTATE') = (institute_id IS NOT NULL))
);
CREATE INDEX idx_database_verifications_expiry ON edu.database_verifications (expires_at);

GRANT USAGE ON SCHEMA edu TO edu_router;
GRANT SELECT, INSERT, UPDATE, DELETE ON edu.database_verifications TO edu_router;
GRANT SELECT, INSERT, UPDATE ON edu.institute_database_configs TO edu_router;
GRANT SELECT (id, status, deleted_at) ON edu.institutes TO edu_router;

CREATE POLICY institutes_router_read ON edu.institutes FOR SELECT TO edu_router USING (true);

-- Operators may change routing status fields (e.g. after a manual re-verify) but never the secret.
GRANT UPDATE (status, last_verified_at, schema_version, version, updated_at) ON edu.institute_database_configs TO edu_operator;
