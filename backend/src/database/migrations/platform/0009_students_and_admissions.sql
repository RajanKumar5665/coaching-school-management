-- 0009_students_and_admissions.sql
-- Phase 3: students (DB-assigned codes), parents, admission requests.

CREATE TYPE edu.student_status AS ENUM ('ACTIVE', 'TRANSFERRED', 'WITHDRAWN', 'ALUMNI');
CREATE TYPE edu.gender AS ENUM ('MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED');
CREATE TYPE edu.admission_source AS ENUM ('MANUAL', 'QR', 'WEBSITE');

CREATE TABLE edu.students (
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
CREATE INDEX idx_students_section ON edu.students (institute_id, section_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_students_batch ON edu.students (institute_id, batch_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_students_name ON edu.students (institute_id, lower(full_name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_students_user ON edu.students (institute_id, user_id) WHERE user_id IS NOT NULL AND deleted_at IS NULL;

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

CREATE TRIGGER trg_students_code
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

CREATE TRIGGER trg_students_placement
  BEFORE INSERT OR UPDATE OF standard_id, section_id, course_id, batch_id ON edu.students
  FOR EACH ROW EXECUTE FUNCTION edu.check_student_placement();

CREATE TABLE edu.parents (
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
CREATE UNIQUE INDEX idx_parents_phone ON edu.parents (institute_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE edu.student_parents (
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

CREATE TABLE edu.admission_requests (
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
CREATE INDEX idx_admission_requests_status ON edu.admission_requests (institute_id, status, created_at DESC);

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['students', 'parents', 'admission_requests']) AS t;
SELECT edu.apply_tenant_rls('student_parents', 'SELECT, INSERT, DELETE');
