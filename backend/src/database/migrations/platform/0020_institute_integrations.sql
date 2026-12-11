-- platform/0020_institute_integrations.sql  (main database only)
-- Phase 3 (vendor console):
--   * edu.institute_integrations: one provider per institute and channel (WhatsApp, SMS, email, payments).
--     Non-secret settings are plain JSON; secrets are one AES-256-GCM ciphertext (key-provider, AAD bound to the
--     institute and channel) and only their field names are ever returned. Only the operator role may touch it;
--     later phases add a restricted read path for senders.
--   * Module catalogue entries for later phases (COMING_SOON until built).

CREATE TYPE edu.integration_channel AS ENUM ('WHATSAPP', 'SMS', 'EMAIL', 'PAYMENTS');

CREATE TABLE edu.institute_integrations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  channel           edu.integration_channel NOT NULL,
  provider          TEXT NOT NULL CHECK (provider ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  settings          JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  secret_ciphertext TEXT CHECK (secret_ciphertext IS NULL OR char_length(secret_ciphertext) <= 8000),
  secret_key_id     TEXT CHECK (secret_key_id IS NULL OR char_length(secret_key_id) BETWEEN 1 AND 200),
  secret_fields     TEXT[] NOT NULL DEFAULT '{}',
  version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by        TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 3 AND 120),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, channel),
  CONSTRAINT institute_integrations_secret_pair CHECK ((secret_ciphertext IS NULL) = (secret_key_id IS NULL))
);

ALTER TABLE edu.institute_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_integrations FORCE ROW LEVEL SECURITY;
CREATE POLICY institute_integrations_operator_all ON edu.institute_integrations
  FOR ALL TO edu_operator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON edu.institute_integrations TO edu_operator;

CREATE TRIGGER trg_institute_integrations_updated_at
  BEFORE UPDATE ON edu.institute_integrations
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Later-phase modules, listed so the vendor sees the full catalogue; they cannot be enabled until built.
INSERT INTO edu.module_catalog (code, name, description, catalog_state, default_state, sort_order) VALUES
  ('documents', 'Documents', 'Certificates, ID cards and letters from templates', 'COMING_SOON', 'COMING_SOON', 150),
  ('whatsapp', 'WhatsApp', 'WhatsApp messages to parents and staff', 'COMING_SOON', 'COMING_SOON', 160),
  ('sms', 'SMS', 'SMS messages to parents and staff', 'COMING_SOON', 'COMING_SOON', 170),
  ('ai_questions', 'AI question generator', 'Question papers generated from uploaded PDFs', 'COMING_SOON', 'COMING_SOON', 180),
  ('reports', 'Reports and analytics', 'Academic, attendance and finance reports', 'COMING_SOON', 'COMING_SOON', 190)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE edu.institutes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;
INSERT INTO edu.institute_module_entitlements (institute_id, module_code, state)
SELECT i.id, c.code, c.default_state
  FROM edu.institutes i
 CROSS JOIN edu.module_catalog c
 WHERE c.code IN ('documents', 'whatsapp', 'sms', 'ai_questions', 'reports')
ON CONFLICT (institute_id, module_code) DO NOTHING;
ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institutes FORCE ROW LEVEL SECURITY;
