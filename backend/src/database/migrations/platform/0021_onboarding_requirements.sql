-- platform/0021_onboarding_requirements.sql  (main database only)
-- Phase 4 (organisation setup):
--   * edu.onboarding_requirements: which setup-checklist items the vendor makes mandatory for an institute.
--     No row means the item's catalogue default (backend onboarding.constants.js). Progress itself is never
--     stored: it is evaluated from live data every time.
--   * The institute side may read whether each integration channel is configured and active (channel and
--     status columns only, its own institute only). Provider settings and secrets stay operator-only.

CREATE TABLE edu.onboarding_requirements (
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  item_code    TEXT NOT NULL CHECK (item_code IN (
    'PROFILE', 'BRANCHES', 'SUPER_ADMIN', 'ACADEMIC_SESSION', 'MODULES', 'MASTER_DATA', 'SIGNATURES',
    'DOCUMENT_SETTINGS', 'INTEGRATIONS')),
  is_required  BOOLEAN NOT NULL,
  updated_by   TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 3 AND 120),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_id, item_code)
);

ALTER TABLE edu.onboarding_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.onboarding_requirements FORCE ROW LEVEL SECURITY;
CREATE POLICY onboarding_requirements_operator_all ON edu.onboarding_requirements
  FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY onboarding_requirements_app_read ON edu.onboarding_requirements
  FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON edu.onboarding_requirements TO edu_operator;
GRANT SELECT ON edu.onboarding_requirements TO edu_app;

-- Column-level grant: edu_app can never select settings or secret columns of an integration.
GRANT SELECT (institute_id, channel, status) ON edu.institute_integrations TO edu_app;
CREATE POLICY institute_integrations_app_status_read ON edu.institute_integrations
  FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
