-- tenant/0008_staff_attendance.sql  (main and dedicated databases)
-- Phase 3A: staff GPS + live selfie attendance. GPS and photos are evidence, not proof of presence:
-- every attempt needs a fresh server-issued challenge, the server records its own timestamps, client
-- integrity signals are stored as flags (never trusted), and evidence is purged after the institute's
-- retention period. Kept strictly separate from student attendance. Idempotent like tenant 0006/0007.

DO $$
BEGIN
  IF to_regtype('edu.staff_attendance_status') IS NULL THEN
    CREATE TYPE edu.staff_attendance_status AS ENUM ('PRESENT', 'LATE', 'HALF_DAY', 'ABSENT');
  END IF;
  IF to_regtype('edu.staff_verification_status') IS NULL THEN
    -- AUTO: all server checks passed, no flags. FLAGGED: passed, with integrity flags to review.
    -- CORRECTED: changed by an approved correction request.
    CREATE TYPE edu.staff_verification_status AS ENUM ('AUTO', 'FLAGGED', 'CORRECTED');
  END IF;
  IF to_regtype('edu.staff_attendance_action') IS NULL THEN
    CREATE TYPE edu.staff_attendance_action AS ENUM ('CHECK_IN', 'CHECK_OUT');
  END IF;
END
$$;

-- Settings: privacy notice (staff must accept the current version) and HH:MM format checks --------
ALTER TABLE edu.institute_attendance_settings
  ADD COLUMN IF NOT EXISTS privacy_notice_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS privacy_notice_text TEXT NOT NULL DEFAULT
    'When you check in or out, this institute records your GPS location (with its accuracy), a live photo taken at that moment and the server time. They are used only to confirm staff attendance, are visible only to the institute owner and authorised administrators, and are deleted after the retention period set by the institute.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_settings_times_format') THEN
    ALTER TABLE edu.institute_attendance_settings ADD CONSTRAINT attendance_settings_times_format CHECK (
      working_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND working_end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND check_in_window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND check_in_window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_settings_privacy_notice') THEN
    ALTER TABLE edu.institute_attendance_settings ADD CONSTRAINT attendance_settings_privacy_notice CHECK (
      privacy_notice_version >= 1 AND char_length(privacy_notice_text) BETWEEN 20 AND 2000
    );
  END IF;
END
$$;

-- Server-issued, single-use challenges (2-minute validity) ------------------------------------------
CREATE TABLE IF NOT EXISTS edu.staff_attendance_challenges (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  member_id    UUID NOT NULL,
  action       edu.staff_attendance_action NOT NULL,
  nonce_hash   TEXT NOT NULL CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id) ON DELETE CASCADE,
  CONSTRAINT staff_attendance_challenges_validity CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes')
);
CREATE INDEX IF NOT EXISTS idx_staff_attendance_challenges_member
  ON edu.staff_attendance_challenges (institute_id, member_id, created_at DESC);

-- Attendance records ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.staff_attendance (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  member_id              UUID NOT NULL,
  attendance_date        DATE NOT NULL,
  shift_number           INTEGER NOT NULL DEFAULT 1 CHECK (shift_number BETWEEN 1 AND 10),
  check_in_at            TIMESTAMPTZ NOT NULL,
  check_in_lat           NUMERIC(10, 7) CHECK (check_in_lat IS NULL OR check_in_lat BETWEEN -90 AND 90),
  check_in_lng           NUMERIC(10, 7) CHECK (check_in_lng IS NULL OR check_in_lng BETWEEN -180 AND 180),
  check_in_accuracy_m    NUMERIC(7, 1) CHECK (check_in_accuracy_m IS NULL OR check_in_accuracy_m >= 0),
  check_in_distance_m    INTEGER CHECK (check_in_distance_m IS NULL OR check_in_distance_m >= 0),
  check_in_photo_key     TEXT CHECK (check_in_photo_key IS NULL OR char_length(check_in_photo_key) BETWEEN 20 AND 300),
  check_in_photo_sha256  TEXT CHECK (check_in_photo_sha256 IS NULL OR check_in_photo_sha256 ~ '^[0-9a-f]{64}$'),
  check_out_at           TIMESTAMPTZ,
  check_out_lat          NUMERIC(10, 7) CHECK (check_out_lat IS NULL OR check_out_lat BETWEEN -90 AND 90),
  check_out_lng          NUMERIC(10, 7) CHECK (check_out_lng IS NULL OR check_out_lng BETWEEN -180 AND 180),
  check_out_accuracy_m   NUMERIC(7, 1) CHECK (check_out_accuracy_m IS NULL OR check_out_accuracy_m >= 0),
  check_out_distance_m   INTEGER CHECK (check_out_distance_m IS NULL OR check_out_distance_m >= 0),
  check_out_photo_key    TEXT CHECK (check_out_photo_key IS NULL OR char_length(check_out_photo_key) BETWEEN 20 AND 300),
  check_out_photo_sha256 TEXT CHECK (check_out_photo_sha256 IS NULL OR check_out_photo_sha256 ~ '^[0-9a-f]{64}$'),
  worked_minutes         INTEGER CHECK (worked_minutes IS NULL OR worked_minutes BETWEEN 0 AND 1440),
  status                 edu.staff_attendance_status NOT NULL,
  verification_status    edu.staff_verification_status NOT NULL DEFAULT 'AUTO',
  integrity_flags        JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(integrity_flags) = 'array'),
  privacy_notice_version INTEGER CHECK (privacy_notice_version IS NULL OR privacy_notice_version >= 1),
  evidence_purged_at     TIMESTAMPTZ,
  version                INTEGER NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, member_id, attendance_date, shift_number),
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT staff_attendance_checkout_after_checkin CHECK (check_out_at IS NULL OR check_out_at > check_in_at),
  CONSTRAINT staff_attendance_distinct_selfies CHECK (check_out_photo_sha256 IS DISTINCT FROM check_in_photo_sha256 OR check_out_photo_sha256 IS NULL),
  CONSTRAINT staff_attendance_worked_after_checkout CHECK ((worked_minutes IS NULL) = (check_out_at IS NULL)),
  CONSTRAINT staff_attendance_coords_paired CHECK (
    (check_in_lat IS NULL) = (check_in_lng IS NULL) AND (check_out_lat IS NULL) = (check_out_lng IS NULL)
  )
);
-- At most one open (not checked-out) record per staff member: concurrent check-ins cannot both win.
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_attendance_one_open
  ON edu.staff_attendance (institute_id, member_id) WHERE check_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_attendance_date ON edu.staff_attendance (institute_id, attendance_date);
CREATE INDEX IF NOT EXISTS idx_staff_attendance_retention
  ON edu.staff_attendance (institute_id, check_in_at) WHERE evidence_purged_at IS NULL;

-- Correction requests -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.attendance_correction_requests (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  member_id              UUID NOT NULL,
  attendance_id          UUID,
  attendance_date        DATE NOT NULL,
  requested_check_in_at  TIMESTAMPTZ NOT NULL,
  requested_check_out_at TIMESTAMPTZ,
  reason                 TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  status                 edu.request_status NOT NULL DEFAULT 'PENDING',
  decided_by             UUID,
  decision_reason        TEXT CHECK (decision_reason IS NULL OR char_length(decision_reason) BETWEEN 3 AND 1000),
  decided_at             TIMESTAMPTZ,
  version                INTEGER NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id),
  FOREIGN KEY (institute_id, attendance_id) REFERENCES edu.staff_attendance(institute_id, id),
  FOREIGN KEY (institute_id, decided_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT attendance_corrections_times CHECK (requested_check_out_at IS NULL OR requested_check_out_at > requested_check_in_at),
  CONSTRAINT attendance_corrections_decision CHECK (
    (status IN ('APPROVED', 'REJECTED')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_reason IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_attendance_corrections_status
  ON edu.attendance_correction_requests (institute_id, status, created_at DESC);
-- One pending request per staff member and day.
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_corrections_one_pending
  ON edu.attendance_correction_requests (institute_id, member_id, attendance_date) WHERE status = 'PENDING';

-- Insert-only attendance audit trail ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.attendance_audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  attendance_id UUID,
  correction_id UUID,
  actor         TEXT NOT NULL CHECK (char_length(actor) BETWEEN 3 AND 120),
  action        TEXT NOT NULL CHECK (char_length(action) BETWEEN 3 AND 60),
  reason        TEXT CHECK (reason IS NULL OR char_length(reason) <= 1000),
  before_state  JSONB,
  after_state   JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, attendance_id) REFERENCES edu.staff_attendance(institute_id, id),
  FOREIGN KEY (institute_id, correction_id) REFERENCES edu.attendance_correction_requests(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_attendance_audit_logs_record
  ON edu.attendance_audit_logs (institute_id, attendance_id, created_at);
CREATE OR REPLACE TRIGGER trg_attendance_audit_logs_immutable BEFORE UPDATE OR DELETE ON edu.attendance_audit_logs
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();

SELECT edu.apply_tenant_rls('staff_attendance_challenges');
SELECT edu.apply_tenant_rls('staff_attendance');
SELECT edu.apply_tenant_rls('attendance_correction_requests');
SELECT edu.apply_tenant_rls('attendance_audit_logs', 'SELECT, INSERT');
