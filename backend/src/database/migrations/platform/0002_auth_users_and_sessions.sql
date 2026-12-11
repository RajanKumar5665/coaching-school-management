-- 0002_auth_users_and_sessions.sql
-- Operator accounts, global tenant user identities, OTP challenges, and refresh sessions.

CREATE TABLE edu.operator_users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         CITEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 150),
  is_active     BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ
);

CREATE TABLE edu.users (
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

CREATE UNIQUE INDEX idx_users_email_active ON edu.users (email) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_users_phone_active ON edu.users (phone) WHERE phone IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_users_google_active ON edu.users (google_id) WHERE google_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE edu.otp_challenges (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target       TEXT NOT NULL CHECK (char_length(target) BETWEEN 3 AND 255),
  channel      TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('SMS', 'EMAIL')),
  purpose      edu.otp_purpose NOT NULL,
  code_hash    TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at   TIMESTAMPTZ NOT NULL,
  consumed_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_otp_challenges_lookup ON edu.otp_challenges (target, purpose, expires_at DESC);

CREATE TABLE edu.user_sessions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type         edu.actor_type NOT NULL,
  operator_user_id   UUID REFERENCES edu.operator_users(id) ON DELETE CASCADE,
  user_id            UUID REFERENCES edu.users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  token_family       UUID NOT NULL,
  device_id          TEXT,
  device_name        TEXT,
  ip_address         INET,
  user_agent         TEXT,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_sessions_actor_xor CHECK (
    (actor_type = 'operator_user' AND operator_user_id IS NOT NULL AND user_id IS NULL)
    OR
    (actor_type = 'tenant_user' AND user_id IS NOT NULL AND operator_user_id IS NULL)
  )
);

CREATE INDEX idx_user_sessions_user ON edu.user_sessions (user_id, revoked_at) WHERE user_id IS NOT NULL;
CREATE INDEX idx_user_sessions_operator ON edu.user_sessions (operator_user_id, revoked_at) WHERE operator_user_id IS NOT NULL;
CREATE INDEX idx_user_sessions_family ON edu.user_sessions (token_family);

-- Privileges: edu_app has ZERO access to operator_users.
GRANT SELECT, INSERT, UPDATE ON edu.users TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.otp_challenges TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.user_sessions TO edu_app;

GRANT SELECT, INSERT, UPDATE ON edu.operator_users TO edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.user_sessions TO edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.users TO edu_operator;
