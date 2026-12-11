-- 0008_academics_and_teachers.sql
-- Phase 3: tenant RLS helper, per-institute number counters, academic structure, teachers.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Applies the standard three-part tenant protection to an institute-owned table:
-- FORCE RLS, an edu_app policy bound to app.institute_id, and an operator read policy.
CREATE OR REPLACE FUNCTION edu.apply_tenant_rls(tbl TEXT, app_privileges TEXT DEFAULT 'SELECT, INSERT, UPDATE')
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('ALTER TABLE edu.%I ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE edu.%I FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format(
    'CREATE POLICY %I ON edu.%I FOR ALL TO edu_app
       USING (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)
       WITH CHECK (institute_id = NULLIF(current_setting(''app.institute_id'', true), '''')::uuid)',
    tbl || '_app_tenant', tbl);
  EXECUTE format('CREATE POLICY %I ON edu.%I FOR SELECT TO edu_operator USING (true)', tbl || '_operator_read', tbl);
  EXECUTE format('GRANT %s ON edu.%I TO edu_app', app_privileges, tbl);
  EXECUTE format('GRANT SELECT ON edu.%I TO edu_operator', tbl);
END;
$$;

-- Per-institute gap-tolerant counters for human-readable numbers (student codes, invoices, receipts).
-- The row lock taken by the upsert serialises concurrent callers within one institute.
CREATE TABLE edu.institute_counters (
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

CREATE TABLE edu.academic_sessions (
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
CREATE UNIQUE INDEX idx_academic_sessions_name ON edu.academic_sessions (institute_id, lower(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_academic_sessions_current ON edu.academic_sessions (institute_id) WHERE is_current AND deleted_at IS NULL;

CREATE TABLE edu.standards (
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
CREATE UNIQUE INDEX idx_standards_name ON edu.standards (institute_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE edu.sections (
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
CREATE UNIQUE INDEX idx_sections_name ON edu.sections (institute_id, standard_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE edu.courses (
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
CREATE UNIQUE INDEX idx_courses_name ON edu.courses (institute_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE edu.batches (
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
CREATE UNIQUE INDEX idx_batches_name ON edu.batches (institute_id, course_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE edu.subjects (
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
CREATE UNIQUE INDEX idx_subjects_name ON edu.subjects
  (institute_id, COALESCE(standard_id, course_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Teachers
-- ---------------------------------------------------------------------------

CREATE TYPE edu.teacher_status AS ENUM ('ACTIVE', 'ON_LEAVE', 'INACTIVE');
CREATE TYPE edu.request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE edu.teachers (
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

CREATE TRIGGER trg_teachers_employee_code
  BEFORE INSERT ON edu.teachers
  FOR EACH ROW EXECUTE FUNCTION edu.assign_teacher_employee_code();

-- A teacher teaches one subject to exactly one section (school) or batch (coaching).
CREATE TABLE edu.faculty_allocations (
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
CREATE UNIQUE INDEX idx_faculty_allocations_unique ON edu.faculty_allocations
  (institute_id, teacher_id, subject_id, COALESCE(section_id, batch_id));
CREATE INDEX idx_faculty_allocations_section ON edu.faculty_allocations (institute_id, section_id) WHERE section_id IS NOT NULL;
CREATE INDEX idx_faculty_allocations_batch ON edu.faculty_allocations (institute_id, batch_id) WHERE batch_id IS NOT NULL;

CREATE TABLE edu.teacher_leaves (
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
CREATE INDEX idx_teacher_leaves_teacher ON edu.teacher_leaves (institute_id, teacher_id, from_date DESC);

CREATE TABLE edu.teacher_salaries (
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

CREATE TRIGGER trg_teacher_salaries_immutable
  BEFORE UPDATE OR DELETE ON edu.teacher_salaries
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY[
  'academic_sessions', 'standards', 'sections', 'courses', 'batches', 'subjects',
  'teachers', 'teacher_leaves'
]) AS t;
SELECT edu.apply_tenant_rls('faculty_allocations', 'SELECT, INSERT, DELETE');
SELECT edu.apply_tenant_rls('teacher_salaries', 'SELECT, INSERT');
