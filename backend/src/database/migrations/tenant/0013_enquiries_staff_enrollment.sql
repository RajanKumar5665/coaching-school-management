-- tenant/0013_enquiries_staff_enrollment.sql  (main + every dedicated database)
-- Phase 5C:
--   * edu.admission_enquiries / edu.enquiry_follow_ups: enquiries before an admission request, with source,
--     counsellor, status, follow-up log and the next follow-up date (reminders). Converting an enquiry
--     creates an admission request and links it.
--   * edu.departments / edu.designations: staff catalogues; teachers get a department and a designation.
--   * edu.batch_enrollments: extra batches of a coaching student (students.batch_id stays the main batch).
--   * Student attendance becomes configurable: daily (one mark per student, day and class) or subject-wise
--     (one mark per subject). The old "one mark per student per day" rule is replaced by one mark per
--     student, day, class and subject, so a student in two batches can be marked in each.

-- ---------------------------------------------------------------------------
-- Admission enquiries
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.admission_enquiries (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_name           TEXT NOT NULL CHECK (char_length(student_name) BETWEEN 1 AND 150),
  guardian_name          TEXT CHECK (guardian_name IS NULL OR char_length(guardian_name) <= 150),
  phone                  TEXT NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  email                  CITEXT,
  standard_id            UUID,
  course_id              UUID,
  source                 TEXT NOT NULL CHECK (source IN
                           ('WALK_IN', 'PHONE', 'WEBSITE', 'REFERRAL', 'SOCIAL_MEDIA', 'ADVERTISEMENT', 'EVENT', 'OTHER')),
  status                 TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN
                           ('NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP', 'CONVERTED', 'LOST')),
  counsellor_member_id   UUID,
  next_follow_up_on      DATE,
  notes                  TEXT CHECK (notes IS NULL OR char_length(notes) <= 2000),
  lost_reason            TEXT CHECK (lost_reason IS NULL OR char_length(lost_reason) <= 500),
  admission_request_id   UUID,
  version                INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by             TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at             TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  CONSTRAINT admission_enquiries_one_interest CHECK (standard_id IS NULL OR course_id IS NULL),
  CONSTRAINT admission_enquiries_closed CHECK (
    (status = 'CONVERTED') = (admission_request_id IS NOT NULL) AND
    (status <> 'LOST' OR lost_reason IS NOT NULL) AND
    (status NOT IN ('CONVERTED', 'LOST') OR next_follow_up_on IS NULL)
  ),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, counsellor_member_id) REFERENCES edu.institute_members(institute_id, id),
  FOREIGN KEY (institute_id, admission_request_id) REFERENCES edu.admission_requests(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_admission_enquiries_follow_up
  ON edu.admission_enquiries (institute_id, next_follow_up_on) WHERE deleted_at IS NULL AND next_follow_up_on IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admission_enquiries_status
  ON edu.admission_enquiries (institute_id, status, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_admission_enquiries_phone ON edu.admission_enquiries (institute_id, phone);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admission_enquiries_request
  ON edu.admission_enquiries (institute_id, admission_request_id) WHERE admission_request_id IS NOT NULL;

SELECT edu.apply_tenant_rls('admission_enquiries');
SELECT edu.apply_branch_scope('admission_enquiries', ARRAY['standards:standard_id', 'courses:course_id', 'anchor']);
DROP TRIGGER IF EXISTS trg_admission_enquiries_updated_at ON edu.admission_enquiries;
CREATE TRIGGER trg_admission_enquiries_updated_at BEFORE UPDATE ON edu.admission_enquiries
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Follow-up log (append-only).
CREATE TABLE IF NOT EXISTS edu.enquiry_follow_ups (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  enquiry_id        UUID NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('CALL', 'VISIT', 'WHATSAPP', 'SMS', 'EMAIL', 'OTHER')),
  note              TEXT NOT NULL CHECK (char_length(note) BETWEEN 2 AND 1000),
  status_after      TEXT NOT NULL,
  next_follow_up_on DATE,
  member_id         UUID NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, enquiry_id) REFERENCES edu.admission_enquiries(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_enquiry_follow_ups_enquiry ON edu.enquiry_follow_ups (institute_id, enquiry_id, created_at);

SELECT edu.apply_tenant_rls('enquiry_follow_ups', 'SELECT, INSERT');
SELECT edu.apply_branch_scope('enquiry_follow_ups', ARRAY['admission_enquiries:enquiry_id']);

-- ---------------------------------------------------------------------------
-- Departments and designations (institute-wide catalogues)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.departments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description  TEXT CHECK (description IS NULL OR char_length(description) <= 300),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_name
  ON edu.departments (institute_id, lower(name)) WHERE deleted_at IS NULL;
SELECT edu.apply_tenant_rls('departments');
DROP TRIGGER IF EXISTS trg_departments_updated_at ON edu.departments;
CREATE TRIGGER trg_departments_updated_at BEFORE UPDATE ON edu.departments
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

CREATE TABLE IF NOT EXISTS edu.designations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  department_id UUID,
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, department_id) REFERENCES edu.departments(institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_designations_name
  ON edu.designations (institute_id, lower(name)) WHERE deleted_at IS NULL;
SELECT edu.apply_tenant_rls('designations');
DROP TRIGGER IF EXISTS trg_designations_updated_at ON edu.designations;
CREATE TRIGGER trg_designations_updated_at BEFORE UPDATE ON edu.designations
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

ALTER TABLE edu.teachers ADD COLUMN IF NOT EXISTS department_id UUID;
ALTER TABLE edu.teachers ADD COLUMN IF NOT EXISTS designation_id UUID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teachers_department_fk') THEN
    ALTER TABLE edu.teachers ADD CONSTRAINT teachers_department_fk
      FOREIGN KEY (institute_id, department_id) REFERENCES edu.departments(institute_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teachers_designation_fk') THEN
    ALTER TABLE edu.teachers ADD CONSTRAINT teachers_designation_fk
      FOREIGN KEY (institute_id, designation_id) REFERENCES edu.designations(institute_id, id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Extra batch enrollments (coaching)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.batch_enrollments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id   UUID NOT NULL,
  batch_id     UUID NOT NULL,
  enrolled_on  DATE NOT NULL,
  ended_on     DATE,
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by   TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT batch_enrollments_dates CHECK (ended_on IS NULL OR ended_on >= enrolled_on),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id)
);
-- One open enrollment per student and batch.
CREATE UNIQUE INDEX IF NOT EXISTS idx_batch_enrollments_open
  ON edu.batch_enrollments (institute_id, student_id, batch_id) WHERE ended_on IS NULL;
CREATE INDEX IF NOT EXISTS idx_batch_enrollments_batch
  ON edu.batch_enrollments (institute_id, batch_id) WHERE ended_on IS NULL;

SELECT edu.apply_tenant_rls('batch_enrollments');
SELECT edu.apply_branch_scope('batch_enrollments', ARRAY['batches:batch_id']);
DROP TRIGGER IF EXISTS trg_batch_enrollments_updated_at ON edu.batch_enrollments;
CREATE TRIGGER trg_batch_enrollments_updated_at BEFORE UPDATE ON edu.batch_enrollments
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Configurable student attendance: daily or subject-wise
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.student_attendance_settings (
  institute_id UUID PRIMARY KEY REFERENCES edu.institutes(id) ON DELETE CASCADE,
  mode         TEXT NOT NULL DEFAULT 'DAILY' CHECK (mode IN ('DAILY', 'SUBJECT')),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by   TEXT CHECK (updated_by IS NULL OR char_length(updated_by) BETWEEN 3 AND 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
SELECT edu.apply_tenant_rls('student_attendance_settings');
DROP TRIGGER IF EXISTS trg_student_attendance_settings_updated_at ON edu.student_attendance_settings;
CREATE TRIGGER trg_student_attendance_settings_updated_at BEFORE UPDATE ON edu.student_attendance_settings
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

ALTER TABLE edu.student_attendance ADD COLUMN IF NOT EXISTS subject_id UUID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_attendance_subject_fk') THEN
    ALTER TABLE edu.student_attendance ADD CONSTRAINT student_attendance_subject_fk
      FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id);
  END IF;
END $$;
-- One mark per student, day, class (section or batch) and subject (none in daily mode).
ALTER TABLE edu.student_attendance DROP CONSTRAINT IF EXISTS student_attendance_institute_id_student_id_attendance_date_key;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_attendance_slot_key') THEN
    ALTER TABLE edu.student_attendance ADD CONSTRAINT student_attendance_slot_key
      UNIQUE NULLS NOT DISTINCT (institute_id, student_id, attendance_date, section_id, batch_id, subject_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_student_attendance_student_date
  ON edu.student_attendance (institute_id, student_id, attendance_date);
