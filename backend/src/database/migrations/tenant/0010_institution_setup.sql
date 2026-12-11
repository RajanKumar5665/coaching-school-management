-- tenant/0010_institution_setup.sql  (main + every dedicated database)
-- Phase 4 (organisation setup). Institute-owned configuration, kept in the institute's own store:
--   * edu.institution_profiles: one row per institute. Common fields plus school-only fields (affiliation,
--     UDISE, principal, management) or coaching-only fields (director). profile_type mirrors the institute's
--     type and CHECKs keep the other type's fields empty.
--   * edu.signature_assets: uploaded signature and stamp images, and the documents each may be used on.
--   * edu.document_settings: numbering, template and signature placement per document type. Documents are
--     generated in a later phase; this only stores how they will look and be numbered.
-- Files live in object storage; only server-generated keys are stored here.

CREATE TABLE IF NOT EXISTS edu.institution_profiles (
  id                               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id                     UUID NOT NULL UNIQUE REFERENCES edu.institutes(id) ON DELETE CASCADE,
  profile_type                     edu.institute_type NOT NULL,
  website                          TEXT CHECK (website IS NULL OR (char_length(website) <= 254 AND website ~ '^https?://')),
  contact_email                    TEXT CHECK (contact_email IS NULL OR char_length(contact_email) <= 254),
  contact_phone                    TEXT CHECK (contact_phone IS NULL OR contact_phone ~ '^[0-9+][0-9 -]{6,19}$'),
  address                          TEXT CHECK (address IS NULL OR char_length(address) <= 500),
  city                             TEXT CHECK (city IS NULL OR char_length(city) <= 80),
  state                            TEXT CHECK (state IS NULL OR char_length(state) <= 80),
  pincode                          TEXT CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  established_year                 INTEGER CHECK (established_year IS NULL OR established_year BETWEEN 1800 AND 2100),
  logo_storage_key                 TEXT CHECK (logo_storage_key IS NULL OR char_length(logo_storage_key) <= 300),
  logo_content_type                TEXT CHECK (logo_content_type IS NULL OR logo_content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  -- School only
  affiliation_board                TEXT CHECK (affiliation_board IS NULL OR affiliation_board IN ('CBSE', 'ICSE', 'STATE_BOARD', 'OTHER', 'NONE')),
  board_name                       TEXT CHECK (board_name IS NULL OR char_length(board_name) <= 120),
  affiliation_number               TEXT CHECK (affiliation_number IS NULL OR char_length(affiliation_number) <= 40),
  recognition_number               TEXT CHECK (recognition_number IS NULL OR char_length(recognition_number) <= 40),
  udise_code                       TEXT CHECK (udise_code IS NULL OR udise_code ~ '^[0-9]{11}$'),
  principal_name                   TEXT CHECK (principal_name IS NULL OR char_length(principal_name) <= 120),
  management_name                  TEXT CHECK (management_name IS NULL OR char_length(management_name) <= 160),
  -- Coaching only
  director_name                    TEXT CHECK (director_name IS NULL OR char_length(director_name) <= 120),
  -- Both
  authorized_signatory_name        TEXT CHECK (authorized_signatory_name IS NULL OR char_length(authorized_signatory_name) <= 120),
  authorized_signatory_designation TEXT CHECK (authorized_signatory_designation IS NULL OR char_length(authorized_signatory_designation) <= 80),
  version                          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by                       TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 3 AND 120),
  created_at                       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT institution_profiles_logo_pair CHECK ((logo_storage_key IS NULL) = (logo_content_type IS NULL)),
  CONSTRAINT institution_profiles_school_fields CHECK (
    profile_type = 'SCHOOL' OR (affiliation_board IS NULL AND board_name IS NULL AND affiliation_number IS NULL
      AND recognition_number IS NULL AND udise_code IS NULL AND principal_name IS NULL AND management_name IS NULL)),
  CONSTRAINT institution_profiles_coaching_fields CHECK (profile_type = 'COACHING' OR director_name IS NULL),
  CONSTRAINT institution_profiles_unaffiliated CHECK (
    affiliation_board IS DISTINCT FROM 'NONE' OR (affiliation_number IS NULL AND board_name IS NULL))
);

CREATE TABLE IF NOT EXISTS edu.signature_assets (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('SIGNATURE', 'STAMP')),
  label             TEXT NOT NULL CHECK (char_length(label) BETWEEN 2 AND 80),
  signer_name       TEXT CHECK (signer_name IS NULL OR char_length(signer_name) <= 120),
  designation       TEXT CHECK (designation IS NULL OR char_length(designation) <= 80),
  storage_key       TEXT NOT NULL CHECK (char_length(storage_key) <= 300),
  content_type      TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes        INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256            TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  allowed_documents TEXT[] NOT NULL DEFAULT '{}' CHECK (allowed_documents <@ ARRAY[
    'MARKSHEET', 'TRANSFER_CERTIFICATE', 'BONAFIDE_CERTIFICATE', 'CHARACTER_CERTIFICATE',
    'COURSE_COMPLETION_CERTIFICATE', 'ID_CARD']::text[]),
  status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by        TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  -- A signer is a person; a stamp has none.
  CONSTRAINT signature_assets_signer CHECK (kind = 'SIGNATURE' OR (signer_name IS NULL AND designation IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_signature_assets_institute ON edu.signature_assets (institute_id, status, kind);

CREATE TABLE IF NOT EXISTS edu.document_settings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id       UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  document_type      TEXT NOT NULL CHECK (document_type IN (
    'MARKSHEET', 'TRANSFER_CERTIFICATE', 'BONAFIDE_CERTIFICATE', 'CHARACTER_CERTIFICATE',
    'COURSE_COMPLETION_CERTIFICATE', 'ID_CARD')),
  number_prefix      TEXT NOT NULL DEFAULT '' CHECK (number_prefix ~ '^[A-Z0-9/-]{0,12}$'),
  number_padding     INTEGER NOT NULL DEFAULT 4 CHECK (number_padding BETWEEN 1 AND 8),
  include_year       BOOLEAN NOT NULL DEFAULT true,
  reset_yearly       BOOLEAN NOT NULL DEFAULT true,
  template_key       TEXT NOT NULL CHECK (template_key ~ '^[a-z0-9-]{2,40}$'),
  show_logo          BOOLEAN NOT NULL DEFAULT true,
  footer_text        TEXT CHECK (footer_text IS NULL OR char_length(footer_text) <= 300),
  signature_id       UUID,
  stamp_id           UUID,
  signature_position TEXT NOT NULL DEFAULT 'RIGHT' CHECK (signature_position IN ('LEFT', 'CENTER', 'RIGHT')),
  version            INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by         TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 3 AND 120),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, document_type),
  FOREIGN KEY (institute_id, signature_id) REFERENCES edu.signature_assets(institute_id, id),
  FOREIGN KEY (institute_id, stamp_id) REFERENCES edu.signature_assets(institute_id, id)
);

SELECT edu.apply_tenant_rls('institution_profiles');
SELECT edu.apply_tenant_rls('signature_assets');
SELECT edu.apply_tenant_rls('document_settings');

DROP TRIGGER IF EXISTS trg_institution_profiles_updated_at ON edu.institution_profiles;
CREATE TRIGGER trg_institution_profiles_updated_at BEFORE UPDATE ON edu.institution_profiles
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();
DROP TRIGGER IF EXISTS trg_signature_assets_updated_at ON edu.signature_assets;
CREATE TRIGGER trg_signature_assets_updated_at BEFORE UPDATE ON edu.signature_assets
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();
DROP TRIGGER IF EXISTS trg_document_settings_updated_at ON edu.document_settings;
CREATE TRIGGER trg_document_settings_updated_at BEFORE UPDATE ON edu.document_settings
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();
