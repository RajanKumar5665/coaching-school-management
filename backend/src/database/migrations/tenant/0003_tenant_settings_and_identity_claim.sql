-- tenant/0003_tenant_settings_and_identity_claim.sql  (main + every dedicated database)
-- Tenant-owned settings initialised during provisioning, and the restricted function that binds a
-- dedicated database to exactly one institute. On the main database the tables already exist
-- (platform 0004) and these statements are no-ops; tests/tenant-schema-equivalence.test.js proves
-- the definitions are identical.

CREATE TABLE IF NOT EXISTS edu.institute_settings (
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

CREATE TABLE IF NOT EXISTS edu.institute_attendance_settings (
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

CREATE TABLE IF NOT EXISTS edu.website_configurations (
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

GRANT SELECT, INSERT, UPDATE ON edu.institute_settings TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.institute_attendance_settings TO edu_app, edu_operator;
GRANT SELECT, INSERT, UPDATE ON edu.website_configurations TO edu_app, edu_operator;

ALTER TABLE edu.institute_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_attendance_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.website_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.website_configurations FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  spec RECORD;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('institute_settings', 'institute_settings_operator_all', 'institute_settings_app_tenant'),
      ('institute_attendance_settings', 'attendance_settings_operator_all', 'attendance_settings_app_tenant'),
      ('website_configurations', 'website_configs_operator_all', 'website_configs_app_tenant')
    ) AS t(tbl, operator_policy, app_policy)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = spec.operator_policy) THEN
      EXECUTE format('CREATE POLICY %I ON edu.%I FOR ALL TO edu_operator USING (true) WITH CHECK (true)', spec.operator_policy, spec.tbl);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = spec.app_policy) THEN
      EXECUTE format(
        'CREATE POLICY %I ON edu.%I FOR ALL TO edu_app
           USING (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)
           WITH CHECK (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)',
        spec.app_policy, spec.tbl);
    END IF;
  END LOOP;
END
$$;

-- Binds this database to one institute, once (ARCHITECTURE §3). Returns true when it bound now, false
-- when it was already bound to the same institute (idempotent retry). Any other case raises.
CREATE OR REPLACE FUNCTION edu.claim_database_identity(p_institute_id UUID, p_database_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, edu
AS $$
DECLARE
  v_identity edu.database_identity%ROWTYPE;
BEGIN
  SELECT * INTO v_identity FROM edu.database_identity FOR UPDATE;
  IF NOT FOUND OR v_identity.mode <> 'DEDICATED' OR v_identity.database_id <> p_database_id THEN
    RAISE EXCEPTION 'Database identity does not match the verified dedicated database.' USING ERRCODE = 'ED010';
  END IF;
  IF v_identity.bound_institute_id IS NULL THEN
    UPDATE edu.database_identity SET bound_institute_id = p_institute_id, bound_at = now();
    RETURN true;
  END IF;
  IF v_identity.bound_institute_id = p_institute_id THEN
    RETURN false;
  END IF;
  RAISE EXCEPTION 'Database is already bound to another institute.' USING ERRCODE = 'ED011';
END;
$$;

REVOKE ALL ON FUNCTION edu.claim_database_identity(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edu.claim_database_identity(UUID, UUID) TO edu_operator;
