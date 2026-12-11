-- 0006_operator_platform_tables.sql
-- Support tickets, platform announcements, global platform settings, and QR invitation helper.

CREATE TYPE edu.ticket_priority AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');
CREATE TYPE edu.ticket_status AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');
CREATE TYPE edu.announcement_target_scope AS ENUM ('ALL', 'SCHOOL', 'COACHING');

CREATE TABLE edu.support_tickets (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id         UUID REFERENCES edu.institutes(id) ON DELETE SET NULL,
  created_by_user_id   UUID REFERENCES edu.users(id) ON DELETE SET NULL,
  subject              TEXT NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 200),
  description          TEXT NOT NULL CHECK (char_length(description) BETWEEN 5 AND 5000),
  priority             edu.ticket_priority NOT NULL DEFAULT 'MEDIUM',
  status               edu.ticket_status NOT NULL DEFAULT 'OPEN',
  assigned_operator_id UUID REFERENCES edu.operator_users(id) ON DELETE SET NULL,
  resolution_note      TEXT,
  resolved_at          TIMESTAMPTZ,
  version              INTEGER NOT NULL DEFAULT 1,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_support_tickets_status ON edu.support_tickets (status, priority, created_at DESC);
CREATE INDEX idx_support_tickets_institute ON edu.support_tickets (institute_id, created_at DESC);

CREATE TABLE edu.platform_announcements (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title                  TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  body                   TEXT NOT NULL CHECK (char_length(body) BETWEEN 5 AND 5000),
  target_scope           edu.announcement_target_scope NOT NULL DEFAULT 'ALL',
  is_published           BOOLEAN NOT NULL DEFAULT false,
  published_at           TIMESTAMPTZ,
  created_by_operator_id UUID NOT NULL REFERENCES edu.operator_users(id),
  version                INTEGER NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_platform_announcements_pub ON edu.platform_announcements (is_published, target_scope, created_at DESC);

CREATE TABLE edu.platform_settings (
  key                    TEXT PRIMARY KEY CHECK (char_length(key) BETWEEN 2 AND 100),
  value                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by_operator_id UUID REFERENCES edu.operator_users(id),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO edu.platform_settings (key, value)
VALUES
  ('subscription_defaults', '{"trialDays": 14, "gracePeriodDays": 7}'::jsonb),
  ('security_defaults', '{"qrTokenTtlDays": 365, "defaultAttendanceRetentionDays": 180}'::jsonb),
  ('platform_branding', '{"platformName": "Education SaaS Platform", "supportEmail": "support@northstar-edu.example"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Grants
GRANT SELECT, INSERT, UPDATE ON edu.support_tickets TO edu_operator;
GRANT SELECT, INSERT ON edu.support_tickets TO edu_app;

GRANT SELECT, INSERT, UPDATE ON edu.platform_announcements TO edu_operator;
GRANT SELECT ON edu.platform_announcements TO edu_app;

GRANT SELECT, INSERT, UPDATE ON edu.platform_settings TO edu_operator;
GRANT SELECT ON edu.platform_settings TO edu_app;

-- RLS on support_tickets so institutes only see their own tickets while operator sees all
ALTER TABLE edu.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.support_tickets FORCE ROW LEVEL SECURITY;

CREATE POLICY support_tickets_operator_all ON edu.support_tickets
  FOR ALL TO edu_operator
  USING (true)
  WITH CHECK (true);

CREATE POLICY support_tickets_app_tenant ON edu.support_tickets
  FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
