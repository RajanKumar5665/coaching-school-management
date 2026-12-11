-- 0004_subscriptions_settings_and_audit.sql
-- Subscription plans, subscriptions, platform payments (insert-only), institute settings, and audit logs.

CREATE TABLE edu.subscription_plans (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  TEXT NOT NULL UNIQUE,
  name                  TEXT NOT NULL,
  monthly_price_paise   edu.paise NOT NULL,
  student_limit         INTEGER NOT NULL CHECK (student_limit > 0),
  teacher_limit         INTEGER NOT NULL CHECK (teacher_limit > 0),
  storage_limit_mb      INTEGER NOT NULL CHECK (storage_limit_mb > 0),
  notification_credits  INTEGER NOT NULL DEFAULT 0 CHECK (notification_credits >= 0),
  custom_domain_allowed BOOLEAN NOT NULL DEFAULT false,
  features              JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active             BOOLEAN NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edu.subscriptions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  plan_id       UUID NOT NULL REFERENCES edu.subscription_plans(id),
  status        edu.subscription_status NOT NULL DEFAULT 'ACTIVE',
  starts_at     TIMESTAMPTZ NOT NULL,
  ends_at       TIMESTAMPTZ NOT NULL,
  grace_ends_at TIMESTAMPTZ,
  trial_ends_at TIMESTAMPTZ,
  auto_renew    BOOLEAN NOT NULL DEFAULT true,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT subscriptions_window_valid CHECK (ends_at >= starts_at)
);

CREATE INDEX idx_subscriptions_institute_status ON edu.subscriptions (institute_id, status);

CREATE TABLE edu.platform_payments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL,
  subscription_id     UUID NOT NULL,
  amount_paise        edu.paise NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  provider            edu.payment_provider NOT NULL DEFAULT 'RAZORPAY',
  status              edu.payment_status NOT NULL DEFAULT 'CAPTURED',
  provider_order_id   TEXT UNIQUE,
  provider_payment_id TEXT UNIQUE,
  invoice_number      TEXT NOT NULL UNIQUE,
  paid_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (institute_id, subscription_id) REFERENCES edu.subscriptions(institute_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_platform_payments_institute ON edu.platform_payments (institute_id, created_at DESC);

CREATE TRIGGER trg_platform_payments_invoice_number
  BEFORE INSERT ON edu.platform_payments
  FOR EACH ROW
  EXECUTE FUNCTION edu.assign_platform_invoice_number();

CREATE TRIGGER trg_platform_payments_immutable
  BEFORE UPDATE OR DELETE ON edu.platform_payments
  FOR EACH ROW
  EXECUTE FUNCTION edu.forbid_mutation();

CREATE TABLE edu.institute_settings (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id              UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE CASCADE,
  timezone                  TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  currency                  TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  academic_year_start_month INTEGER NOT NULL DEFAULT 4 CHECK (academic_year_start_month BETWEEN 1 AND 12),
  notification_config       JSONB NOT NULL DEFAULT '{}'::jsonb,
  privacy_notice_version    TEXT NOT NULL DEFAULT '1.0',
  version                   INTEGER NOT NULL DEFAULT 1,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edu.institute_attendance_settings (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id               UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE CASCADE,
  latitude                   NUMERIC(10, 7) CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude                  NUMERIC(10, 7) CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  allowed_radius_meters      INTEGER NOT NULL DEFAULT 100 CHECK (allowed_radius_meters BETWEEN 10 AND 5000),
  max_gps_accuracy_meters    INTEGER NOT NULL DEFAULT 50 CHECK (max_gps_accuracy_meters BETWEEN 5 AND 500),
  working_start_time         TEXT NOT NULL DEFAULT '09:00',
  working_end_time           TEXT NOT NULL DEFAULT '17:00',
  check_in_window_start      TEXT NOT NULL DEFAULT '07:00',
  check_in_window_end        TEXT NOT NULL DEFAULT '12:00',
  late_threshold_minutes     INTEGER NOT NULL DEFAULT 15 CHECK (late_threshold_minutes BETWEEN 0 AND 240),
  half_day_threshold_minutes INTEGER NOT NULL DEFAULT 240 CHECK (half_day_threshold_minutes BETWEEN 60 AND 720),
  allow_multiple_shifts      BOOLEAN NOT NULL DEFAULT false,
  break_duration_minutes     INTEGER NOT NULL DEFAULT 0 CHECK (break_duration_minutes BETWEEN 0 AND 180),
  evidence_retention_days    INTEGER NOT NULL DEFAULT 180 CHECK (evidence_retention_days BETWEEN 30 AND 1825),
  version                    INTEGER NOT NULL DEFAULT 1,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT attendance_coords_paired CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE TABLE edu.website_configurations (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id              UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE CASCADE,
  template_key              TEXT NOT NULL DEFAULT 'classic-school',
  theme_config              JSONB NOT NULL DEFAULT '{}'::jsonb,
  hero_title                TEXT,
  hero_subtitle             TEXT,
  banners                   JSONB NOT NULL DEFAULT '[]'::jsonb,
  about_text                TEXT,
  contact_info              JSONB NOT NULL DEFAULT '{}'::jsonb,
  social_links              JSONB NOT NULL DEFAULT '{}'::jsonb,
  admission_enquiry_enabled BOOLEAN NOT NULL DEFAULT true,
  is_published              BOOLEAN NOT NULL DEFAULT false,
  version                   INTEGER NOT NULL DEFAULT 1,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edu.audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID REFERENCES edu.institutes(id) ON DELETE SET NULL,
  actor         TEXT NOT NULL,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT,
  ip_address    INET,
  user_agent    TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_institute ON edu.audit_logs (institute_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor ON edu.audit_logs (actor, created_at DESC);

CREATE TRIGGER trg_audit_logs_require_actor
  BEFORE INSERT ON edu.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION edu.require_actor_context();

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON edu.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION edu.forbid_mutation();

-- Grants
GRANT SELECT ON edu.subscription_plans TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.subscription_plans TO edu_operator;

GRANT SELECT ON edu.subscriptions TO edu_app;
GRANT SELECT, INSERT, UPDATE ON edu.subscriptions TO edu_operator;

GRANT SELECT ON edu.platform_payments TO edu_app;
GRANT SELECT, INSERT ON edu.platform_payments TO edu_operator;

GRANT SELECT, INSERT, UPDATE ON edu.institute_settings TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.institute_attendance_settings TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.website_configurations TO edu_app, edu_operator;

GRANT SELECT, INSERT ON edu.audit_logs TO edu_app, edu_operator;

GRANT USAGE, SELECT ON SEQUENCE edu.institute_code_seq TO edu_operator;
GRANT USAGE, SELECT ON SEQUENCE edu.platform_invoice_seq TO edu_operator;

-- Row-Level Security
ALTER TABLE edu.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY subscriptions_operator_all ON edu.subscriptions FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY subscriptions_app_tenant ON edu.subscriptions FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.platform_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.platform_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_payments_operator_all ON edu.platform_payments FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY platform_payments_app_tenant ON edu.platform_payments FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.institute_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY institute_settings_operator_all ON edu.institute_settings FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY institute_settings_app_tenant ON edu.institute_settings FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.institute_attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_attendance_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_settings_operator_all ON edu.institute_attendance_settings FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY attendance_settings_app_tenant ON edu.institute_attendance_settings FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.website_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.website_configurations FORCE ROW LEVEL SECURITY;
CREATE POLICY website_configs_operator_all ON edu.website_configurations FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY website_configs_app_tenant ON edu.website_configurations FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);

ALTER TABLE edu.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_operator_all ON edu.audit_logs FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY audit_logs_app_tenant ON edu.audit_logs FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (
    institute_id IS NULL
    OR institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid
  );
