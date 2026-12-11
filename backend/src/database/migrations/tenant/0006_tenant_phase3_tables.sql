-- tenant/0006_tenant_phase3_tables.sql  (main + every dedicated database)
-- Phase 3 tenant tables (academics, teachers, students, admissions, student attendance, fees) and a
-- tenant-local audit log, so these modules can run on a dedicated database. On the main database every
-- object already exists (platform 0004/0008-0013) and each statement is a no-op or an identical
-- re-definition; tests/tenant-schema-equivalence.test.js proves main and dedicated definitions match.
-- Generated from platform 0008-0011 with idempotency transforms, then reviewed.

-- Idempotent replacement of the 0008 helper (CREATE POLICY has no IF NOT EXISTS).
CREATE OR REPLACE FUNCTION edu.apply_tenant_rls(tbl TEXT, app_privileges TEXT DEFAULT 'SELECT, INSERT, UPDATE')
RETURNS VOID
LANGUAGE plpgsql
AS $fn$
BEGIN
  EXECUTE format('ALTER TABLE edu.%I ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE edu.%I FORCE ROW LEVEL SECURITY', tbl);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = tbl AND policyname = tbl || '_app_tenant') THEN
    EXECUTE format(
      'CREATE POLICY %I ON edu.%I FOR ALL TO edu_app
         USING (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)
         WITH CHECK (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)',
      tbl || '_app_tenant', tbl);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = tbl AND policyname = tbl || '_operator_read') THEN
    EXECUTE format('CREATE POLICY %I ON edu.%I FOR SELECT TO edu_operator USING (true)', tbl || '_operator_read', tbl);
  END IF;
  EXECUTE format('GRANT %s ON edu.%I TO edu_app', app_privileges, tbl);
  EXECUTE format('GRANT SELECT ON edu.%I TO edu_operator', tbl);
END;
$fn$;

-- ===== from platform/0008_academics_and_teachers.sql =====
-- Phase 3: tenant RLS helper, per-institute number counters, academic structure, teachers.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Applies the standard three-part tenant protection to an institute-owned table:
-- FORCE RLS, an edu_app policy bound to app.institute_id, and an operator read policy.
-- (apply_tenant_rls: idempotent version defined at the top of this file)

-- Per-institute gap-tolerant counters for human-readable numbers (student codes, invoices, receipts).
-- The row lock taken by the upsert serialises concurrent callers within one institute.
CREATE TABLE IF NOT EXISTS edu.institute_counters (
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  counter_key  TEXT NOT NULL CHECK (counter_key ~ '^[a-z_]{2,40}$'),
  last_value   BIGINT NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  PRIMARY KEY (institute_id, counter_key)
);

SELECT edu.apply_tenant_rls('institute_counters');

CREATE OR REPLACE FUNCTION edu.next_institute_counter(p_institute_id UUID, p_key TEXT)
RETURNS BIGINT
LANGUAGE sql
AS $$
  INSERT INTO edu.institute_counters AS c (institute_id, counter_key, last_value)
  VALUES (p_institute_id, p_key, 1)
  ON CONFLICT (institute_id, counter_key) DO UPDATE SET last_value = c.last_value + 1
  RETURNING last_value;
$$;

CREATE OR REPLACE FUNCTION edu.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Academic structure (school: sessions/standards/sections; coaching: courses/batches)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS edu.academic_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 60),
  starts_on    DATE NOT NULL,
  ends_on      DATE NOT NULL,
  is_current   BOOLEAN NOT NULL DEFAULT false,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  CONSTRAINT academic_sessions_window CHECK (ends_on > starts_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_sessions_name ON edu.academic_sessions (institute_id, lower(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_sessions_current ON edu.academic_sessions (institute_id) WHERE is_current AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.standards (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 1000),
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_standards_name ON edu.standards (institute_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.sections (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  standard_id  UUID NOT NULL,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 30),
  capacity     INTEGER CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 500),
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sections_name ON edu.sections (institute_id, standard_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.courses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id    UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name            TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  code            TEXT CHECK (code IS NULL OR code ~ '^[A-Z0-9_-]{2,20}$'),
  description     TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  duration_months INTEGER CHECK (duration_months IS NULL OR duration_months BETWEEN 1 AND 120),
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ,
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_name ON edu.courses (institute_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.batches (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  course_id    UUID NOT NULL,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  start_time   TIME,
  end_time     TIME,
  days_of_week SMALLINT[] NOT NULL DEFAULT '{}'
               CHECK (days_of_week <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[]),
  capacity     INTEGER CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 1000),
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  CONSTRAINT batches_timing CHECK ((start_time IS NULL) = (end_time IS NULL) AND (end_time IS NULL OR end_time > start_time))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_name ON edu.batches (institute_id, course_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS edu.subjects (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  code         TEXT CHECK (code IS NULL OR code ~ '^[A-Z0-9_-]{2,20}$'),
  standard_id  UUID,
  course_id    UUID,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  CONSTRAINT subjects_single_parent CHECK (standard_id IS NULL OR course_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_name ON edu.subjects
  (institute_id, COALESCE(standard_id, course_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Teachers
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF to_regtype('edu.teacher_status') IS NULL THEN
    CREATE TYPE edu.teacher_status AS ENUM ('ACTIVE', 'ON_LEAVE', 'INACTIVE');
  END IF;
END
$$;
DO $$
BEGIN
  IF to_regtype('edu.request_status') IS NULL THEN
    CREATE TYPE edu.request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS edu.teachers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id   UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  member_id      UUID NOT NULL,
  employee_code  TEXT NOT NULL,
  qualification  TEXT CHECK (qualification IS NULL OR char_length(qualification) <= 200),
  specialization TEXT CHECK (specialization IS NULL OR char_length(specialization) <= 200),
  joining_date   DATE,
  status         edu.teacher_status NOT NULL DEFAULT 'ACTIVE',
  version        INTEGER NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at     TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, member_id),
  UNIQUE (institute_id, employee_code),
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id)
);

CREATE OR REPLACE FUNCTION edu.assign_teacher_employee_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.employee_code IS NULL OR btrim(NEW.employee_code) = '' THEN
    NEW.employee_code := 'TCH-' || lpad(edu.next_institute_counter(NEW.institute_id, 'teacher')::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_teachers_employee_code
  BEFORE INSERT ON edu.teachers
  FOR EACH ROW EXECUTE FUNCTION edu.assign_teacher_employee_code();

-- A teacher teaches one subject to exactly one section (school) or batch (coaching).
CREATE TABLE IF NOT EXISTS edu.faculty_allocations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  teacher_id   UUID NOT NULL,
  subject_id   UUID NOT NULL,
  section_id   UUID,
  batch_id     UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, teacher_id) REFERENCES edu.teachers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id),
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  CONSTRAINT faculty_allocations_one_group CHECK ((section_id IS NULL) <> (batch_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_faculty_allocations_unique ON edu.faculty_allocations
  (institute_id, teacher_id, subject_id, COALESCE(section_id, batch_id));
CREATE INDEX IF NOT EXISTS idx_faculty_allocations_section ON edu.faculty_allocations (institute_id, section_id) WHERE section_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_faculty_allocations_batch ON edu.faculty_allocations (institute_id, batch_id) WHERE batch_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS edu.teacher_leaves (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  teacher_id    UUID NOT NULL,
  from_date     DATE NOT NULL,
  to_date       DATE NOT NULL,
  reason        TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  status        edu.request_status NOT NULL DEFAULT 'PENDING',
  decision_note TEXT CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  decided_by    UUID,
  decided_at    TIMESTAMPTZ,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, teacher_id) REFERENCES edu.teachers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, decided_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT teacher_leaves_window CHECK (to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS idx_teacher_leaves_teacher ON edu.teacher_leaves (institute_id, teacher_id, from_date DESC);

CREATE TABLE IF NOT EXISTS edu.teacher_salaries (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  teacher_id    UUID NOT NULL,
  salary_month  DATE NOT NULL CHECK (extract(day FROM salary_month) = 1),
  amount_paise  edu.paise NOT NULL,
  paid_on       DATE,
  note          TEXT CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_by   UUID NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, teacher_id, salary_month),
  FOREIGN KEY (institute_id, teacher_id) REFERENCES edu.teachers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, recorded_by) REFERENCES edu.institute_members(institute_id, id)
);

CREATE OR REPLACE TRIGGER trg_teacher_salaries_immutable
  BEFORE UPDATE OR DELETE ON edu.teacher_salaries
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY[
  'academic_sessions', 'standards', 'sections', 'courses', 'batches', 'subjects',
  'teachers', 'teacher_leaves'
]) AS t;
SELECT edu.apply_tenant_rls('faculty_allocations', 'SELECT, INSERT, DELETE');
SELECT edu.apply_tenant_rls('teacher_salaries', 'SELECT, INSERT');

-- ===== from platform/0009_students_and_admissions.sql =====
-- Phase 3: students (DB-assigned codes), parents, admission requests.

DO $$
BEGIN
  IF to_regtype('edu.student_status') IS NULL THEN
    CREATE TYPE edu.student_status AS ENUM ('ACTIVE', 'TRANSFERRED', 'WITHDRAWN', 'ALUMNI');
  END IF;
END
$$;
DO $$
BEGIN
  IF to_regtype('edu.gender') IS NULL THEN
    CREATE TYPE edu.gender AS ENUM ('MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED');
  END IF;
END
$$;
DO $$
BEGIN
  IF to_regtype('edu.admission_source') IS NULL THEN
    CREATE TYPE edu.admission_source AS ENUM ('MANUAL', 'QR', 'WEBSITE');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS edu.students (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_code        TEXT NOT NULL,
  user_id             UUID REFERENCES edu.users(id),
  full_name           TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 150),
  gender              edu.gender NOT NULL DEFAULT 'UNDISCLOSED',
  date_of_birth       DATE CHECK (date_of_birth IS NULL OR date_of_birth > DATE '1900-01-01'),
  email               CITEXT,
  phone               TEXT CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
  address             TEXT CHECK (address IS NULL OR char_length(address) <= 500),
  admission_date      DATE NOT NULL DEFAULT CURRENT_DATE,
  academic_session_id UUID,
  standard_id         UUID,
  section_id          UUID,
  course_id           UUID,
  batch_id            UUID,
  roll_number         TEXT CHECK (roll_number IS NULL OR char_length(roll_number) <= 20),
  status              edu.student_status NOT NULL DEFAULT 'ACTIVE',
  status_reason       TEXT CHECK (status_reason IS NULL OR char_length(status_reason) <= 500),
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at          TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, student_code),
  FOREIGN KEY (institute_id, academic_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_students_section ON edu.students (institute_id, section_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_students_batch ON edu.students (institute_id, batch_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_students_name ON edu.students (institute_id, lower(full_name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_user ON edu.students (institute_id, user_id) WHERE user_id IS NOT NULL AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION edu.assign_student_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.student_code IS NULL OR btrim(NEW.student_code) = '' THEN
    NEW.student_code := 'STU-' || lpad(edu.next_institute_counter(NEW.institute_id, 'student')::text, 5, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_students_code
  BEFORE INSERT ON edu.students
  FOR EACH ROW EXECUTE FUNCTION edu.assign_student_code();

-- A section must belong to the student's standard; a batch to the student's course.
CREATE OR REPLACE FUNCTION edu.check_student_placement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.section_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM edu.sections s
    WHERE s.institute_id = NEW.institute_id AND s.id = NEW.section_id
      AND s.standard_id IS NOT DISTINCT FROM NEW.standard_id
  ) THEN
    RAISE EXCEPTION 'Section does not belong to the selected standard.' USING ERRCODE = '23514';
  END IF;
  IF NEW.batch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM edu.batches b
    WHERE b.institute_id = NEW.institute_id AND b.id = NEW.batch_id
      AND b.course_id IS NOT DISTINCT FROM NEW.course_id
  ) THEN
    RAISE EXCEPTION 'Batch does not belong to the selected course.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_students_placement
  BEFORE INSERT OR UPDATE OF standard_id, section_id, course_id, batch_id ON edu.students
  FOR EACH ROW EXECUTE FUNCTION edu.check_student_placement();

CREATE TABLE IF NOT EXISTS edu.parents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  user_id      UUID REFERENCES edu.users(id),
  full_name    TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 150),
  phone        TEXT CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
  email        CITEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT parents_contact CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_parents_phone ON edu.parents (institute_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE IF NOT EXISTS edu.student_parents (
  institute_id UUID NOT NULL,
  student_id   UUID NOT NULL,
  parent_id    UUID NOT NULL,
  relation     TEXT NOT NULL CHECK (relation IN ('FATHER', 'MOTHER', 'GUARDIAN', 'OTHER')),
  is_primary   BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_id, student_id, parent_id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, parent_id) REFERENCES edu.parents(institute_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS edu.admission_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  full_name           TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 150),
  gender              edu.gender NOT NULL DEFAULT 'UNDISCLOSED',
  date_of_birth       DATE,
  email               CITEXT,
  phone               TEXT CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
  guardian_name       TEXT CHECK (guardian_name IS NULL OR char_length(guardian_name) <= 150),
  guardian_phone      TEXT CHECK (guardian_phone IS NULL OR guardian_phone ~ '^[6-9][0-9]{9}$'),
  address             TEXT CHECK (address IS NULL OR char_length(address) <= 500),
  standard_id         UUID,
  course_id           UUID,
  batch_id            UUID,
  source              edu.admission_source NOT NULL DEFAULT 'MANUAL',
  requested_by_user   UUID REFERENCES edu.users(id),
  status              edu.request_status NOT NULL DEFAULT 'PENDING',
  decision_note       TEXT CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  decided_by          UUID,
  decided_at          TIMESTAMPTZ,
  student_id          UUID,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  FOREIGN KEY (institute_id, decided_by) REFERENCES edu.institute_members(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  CONSTRAINT admission_contact CHECK (phone IS NOT NULL OR email IS NOT NULL OR guardian_phone IS NOT NULL),
  CONSTRAINT admission_decision CHECK (
    (status = 'PENDING') = (decided_at IS NULL)
    AND (status <> 'APPROVED' OR student_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_admission_requests_status ON edu.admission_requests (institute_id, status, created_at DESC);

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['students', 'parents', 'admission_requests']) AS t;
SELECT edu.apply_tenant_rls('student_parents', 'SELECT, INSERT, DELETE');

-- ===== from platform/0010_student_attendance.sql =====
-- Phase 3: daily student attendance (kept separate from staff attendance) and correction requests.

DO $$
BEGIN
  IF to_regtype('edu.student_attendance_status') IS NULL THEN
    CREATE TYPE edu.student_attendance_status AS ENUM ('PRESENT', 'ABSENT', 'LATE');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS edu.student_attendance (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id    UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id      UUID NOT NULL,
  attendance_date DATE NOT NULL,
  section_id      UUID,
  batch_id        UUID,
  status          edu.student_attendance_status NOT NULL,
  remarks         TEXT CHECK (remarks IS NULL OR char_length(remarks) <= 300),
  marked_by       UUID NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, student_id, attendance_date),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  FOREIGN KEY (institute_id, marked_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT student_attendance_one_group CHECK (section_id IS NULL OR batch_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_student_attendance_section_date ON edu.student_attendance (institute_id, section_id, attendance_date);
CREATE INDEX IF NOT EXISTS idx_student_attendance_batch_date ON edu.student_attendance (institute_id, batch_id, attendance_date);

CREATE TABLE IF NOT EXISTS edu.student_attendance_corrections (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  attendance_id    UUID NOT NULL,
  requested_status edu.student_attendance_status NOT NULL,
  reason           TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  requested_by     UUID NOT NULL,
  status           edu.request_status NOT NULL DEFAULT 'PENDING',
  decision_note    TEXT CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  decided_by       UUID,
  decided_at       TIMESTAMPTZ,
  version          INTEGER NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, attendance_id) REFERENCES edu.student_attendance(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, requested_by) REFERENCES edu.institute_members(institute_id, id),
  FOREIGN KEY (institute_id, decided_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT attendance_correction_decision CHECK ((status = 'PENDING') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_corrections_open ON edu.student_attendance_corrections (institute_id, attendance_id)
  WHERE status = 'PENDING';

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['student_attendance', 'student_attendance_corrections']) AS t;

-- ===== from platform/0011_fees_and_payments.sql =====
-- Phase 3: fee structures, installments, discounts, invoices, insert-only payments/receipts/refunds.

DO $$
BEGIN
  IF to_regtype('edu.invoice_status') IS NULL THEN
    CREATE TYPE edu.invoice_status AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED');
  END IF;
END
$$;
DO $$
BEGIN
  IF to_regtype('edu.fee_payment_method') IS NULL THEN
    CREATE TYPE edu.fee_payment_method AS ENUM ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD', 'RAZORPAY');
  END IF;
END
$$;
DO $$
BEGIN
  IF to_regtype('edu.discount_type') IS NULL THEN
    CREATE TYPE edu.discount_type AS ENUM ('FIXED', 'PERCENT');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS edu.fee_structures (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name                TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  academic_session_id UUID,
  standard_id         UUID,
  course_id           UUID,
  total_paise         edu.paise NOT NULL CHECK (total_paise > 0),
  late_fee_paise      edu.paise NOT NULL DEFAULT 0,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, academic_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  CONSTRAINT fee_structures_single_target CHECK (standard_id IS NULL OR course_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_structures_name ON edu.fee_structures (institute_id, lower(name));

CREATE TABLE IF NOT EXISTS edu.fee_installments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  fee_structure_id UUID NOT NULL,
  sequence         INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 24),
  label            TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  due_date         DATE NOT NULL,
  amount_paise     edu.paise NOT NULL CHECK (amount_paise > 0),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, fee_structure_id, sequence),
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id) ON DELETE CASCADE
);

-- Installments must add up to the structure total; checked at commit so both can be inserted together.
CREATE OR REPLACE FUNCTION edu.check_fee_installment_total()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_structure_id UUID;
  v_total BIGINT;
  v_sum BIGINT;
BEGIN
  v_structure_id := COALESCE(NEW.fee_structure_id, OLD.fee_structure_id);
  SELECT total_paise INTO v_total FROM edu.fee_structures WHERE id = v_structure_id;
  IF v_total IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum(amount_paise), 0) INTO v_sum FROM edu.fee_installments WHERE fee_structure_id = v_structure_id;
  IF v_sum <> v_total THEN
    RAISE EXCEPTION 'Installments (%) must add up to the fee total (%).', v_sum, v_total USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_fee_installments_total' AND tgrelid = 'edu.fee_installments'::regclass) THEN
    CREATE CONSTRAINT TRIGGER trg_fee_installments_total
      AFTER INSERT OR UPDATE OR DELETE ON edu.fee_installments
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION edu.check_fee_installment_total();
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS edu.student_fee_discounts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id       UUID NOT NULL,
  fee_structure_id UUID,
  discount_type    edu.discount_type NOT NULL,
  amount_paise     edu.paise,
  percent_bps      INTEGER CHECK (percent_bps IS NULL OR percent_bps BETWEEN 1 AND 10000),
  reason           TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  created_by       UUID NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id),
  FOREIGN KEY (institute_id, created_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT discount_value CHECK (
    (discount_type = 'FIXED' AND amount_paise > 0 AND percent_bps IS NULL)
    OR (discount_type = 'PERCENT' AND percent_bps IS NOT NULL AND amount_paise IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS edu.invoices (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  invoice_number   TEXT NOT NULL,
  student_id       UUID NOT NULL,
  fee_structure_id UUID,
  installment_id   UUID,
  description      TEXT NOT NULL CHECK (char_length(description) BETWEEN 2 AND 200),
  due_date         DATE NOT NULL,
  gross_paise      edu.paise NOT NULL CHECK (gross_paise > 0),
  discount_paise   edu.paise NOT NULL DEFAULT 0,
  late_fee_paise   edu.paise NOT NULL DEFAULT 0,
  paid_paise       edu.paise NOT NULL DEFAULT 0,
  status           edu.invoice_status NOT NULL DEFAULT 'UNPAID',
  cancel_reason    TEXT CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  version          INTEGER NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, invoice_number),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id),
  FOREIGN KEY (institute_id, installment_id) REFERENCES edu.fee_installments(institute_id, id),
  CONSTRAINT invoices_discount_bound CHECK (discount_paise <= gross_paise),
  CONSTRAINT invoices_paid_bound CHECK (paid_paise <= gross_paise - discount_paise + late_fee_paise),
  CONSTRAINT invoices_status_consistent CHECK (
    CASE status
      WHEN 'CANCELLED' THEN paid_paise = 0
      WHEN 'PAID' THEN paid_paise = gross_paise - discount_paise + late_fee_paise
      WHEN 'UNPAID' THEN paid_paise = 0 AND gross_paise - discount_paise + late_fee_paise > 0
      ELSE paid_paise > 0 AND paid_paise < gross_paise - discount_paise + late_fee_paise
    END
  )
);
CREATE INDEX IF NOT EXISTS idx_invoices_student ON edu.invoices (institute_id, student_id, due_date);
CREATE INDEX IF NOT EXISTS idx_invoices_open ON edu.invoices (institute_id, due_date) WHERE status IN ('UNPAID', 'PARTIALLY_PAID');
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_installment_once ON edu.invoices (institute_id, student_id, installment_id)
  WHERE installment_id IS NOT NULL AND status <> 'CANCELLED';

CREATE OR REPLACE FUNCTION edu.assign_invoice_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR btrim(NEW.invoice_number) = '' THEN
    NEW.invoice_number := 'INV-' || lpad(edu.next_institute_counter(NEW.institute_id, 'invoice')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_invoices_number
  BEFORE INSERT ON edu.invoices
  FOR EACH ROW EXECUTE FUNCTION edu.assign_invoice_number();

CREATE TABLE IF NOT EXISTS edu.payment_transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  invoice_id          UUID NOT NULL,
  student_id          UUID NOT NULL,
  amount_paise        edu.paise NOT NULL CHECK (amount_paise > 0),
  method              edu.fee_payment_method NOT NULL,
  reference           TEXT CHECK (reference IS NULL OR char_length(reference) <= 120),
  provider_payment_id TEXT UNIQUE,
  recorded_by         UUID,
  paid_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, invoice_id) REFERENCES edu.invoices(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  FOREIGN KEY (institute_id, recorded_by) REFERENCES edu.institute_members(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_invoice ON edu.payment_transactions (institute_id, invoice_id);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_paid_at ON edu.payment_transactions (institute_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS edu.fee_receipts (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  payment_transaction_id UUID NOT NULL,
  receipt_number         TEXT NOT NULL,
  issued_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, receipt_number),
  UNIQUE (institute_id, payment_transaction_id),
  FOREIGN KEY (institute_id, payment_transaction_id) REFERENCES edu.payment_transactions(institute_id, id)
);

CREATE OR REPLACE FUNCTION edu.assign_receipt_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.receipt_number IS NULL OR btrim(NEW.receipt_number) = '' THEN
    NEW.receipt_number := 'RCPT-' || lpad(edu.next_institute_counter(NEW.institute_id, 'receipt')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_fee_receipts_number
  BEFORE INSERT ON edu.fee_receipts
  FOR EACH ROW EXECUTE FUNCTION edu.assign_receipt_number();

CREATE TABLE IF NOT EXISTS edu.fee_refunds (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  payment_transaction_id UUID NOT NULL,
  amount_paise           edu.paise NOT NULL CHECK (amount_paise > 0),
  reason                 TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  refunded_by            UUID NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, payment_transaction_id) REFERENCES edu.payment_transactions(institute_id, id),
  FOREIGN KEY (institute_id, refunded_by) REFERENCES edu.institute_members(institute_id, id)
);

-- Ledger tables are insert-only.
CREATE OR REPLACE TRIGGER trg_payment_transactions_immutable BEFORE UPDATE OR DELETE ON edu.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();
CREATE OR REPLACE TRIGGER trg_fee_receipts_immutable BEFORE UPDATE OR DELETE ON edu.fee_receipts
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();
CREATE OR REPLACE TRIGGER trg_fee_refunds_immutable BEFORE UPDATE OR DELETE ON edu.fee_refunds
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['fee_structures', 'fee_installments', 'invoices']) AS t;
SELECT edu.apply_tenant_rls(t, 'SELECT, INSERT')
  FROM unnest(ARRAY['student_fee_discounts', 'payment_transactions', 'fee_receipts', 'fee_refunds']) AS t;

-- ===== tenant-local audit log (same definition as platform 0013) =====
-- Tenant activity on a dedicated database is audited in that database; operator actions stay central.
CREATE TABLE IF NOT EXISTS edu.audit_logs (
  id            UUID NOT NULL DEFAULT gen_random_uuid(),
  institute_id  UUID REFERENCES edu.institutes(id) ON DELETE SET NULL,
  actor         TEXT NOT NULL,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT,
  ip_address    INET,
  user_agent    TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX IF NOT EXISTS idx_audit_logs_institute ON edu.audit_logs (institute_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON edu.audit_logs (actor, created_at DESC);
CREATE TABLE IF NOT EXISTS edu.audit_logs_default PARTITION OF edu.audit_logs DEFAULT;

CREATE OR REPLACE FUNCTION edu.create_audit_log_partition(p_month DATE)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_start DATE := date_trunc('month', p_month)::date;
  v_end DATE := (date_trunc('month', p_month) + interval '1 month')::date;
  v_name TEXT := format('audit_logs_y%sm%s', to_char(v_start, 'YYYY'), to_char(v_start, 'MM'));
BEGIN
  IF to_regclass('edu.' || v_name) IS NULL THEN
    EXECUTE format('CREATE TABLE edu.%I PARTITION OF edu.audit_logs FOR VALUES FROM (%L) TO (%L)', v_name, v_start, v_end);
  END IF;
  RETURN v_name;
END;
$$;
REVOKE ALL ON FUNCTION edu.create_audit_log_partition(DATE) FROM PUBLIC;

DO $$
DECLARE
  v_month DATE := date_trunc('month', now())::date;
BEGIN
  FOR i IN 0..12 LOOP
    PERFORM edu.create_audit_log_partition((v_month + make_interval(months => i))::date);
  END LOOP;
END
$$;

CREATE OR REPLACE TRIGGER trg_audit_logs_require_actor
  BEFORE INSERT ON edu.audit_logs
  FOR EACH ROW EXECUTE FUNCTION edu.require_actor_context();

CREATE OR REPLACE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON edu.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION edu.forbid_mutation();

GRANT SELECT, INSERT ON edu.audit_logs TO edu_app, edu_operator;
ALTER TABLE edu.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.audit_logs FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'audit_logs_operator_all') THEN
    CREATE POLICY audit_logs_operator_all ON edu.audit_logs FOR ALL TO edu_operator USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND policyname = 'audit_logs_app_tenant') THEN
    CREATE POLICY audit_logs_app_tenant ON edu.audit_logs FOR ALL TO edu_app
      USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
      WITH CHECK (
        institute_id IS NULL
        OR institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid
      );
  END IF;
END
$$;
