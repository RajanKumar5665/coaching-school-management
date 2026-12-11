-- tenant/0012_homework.sql  (main + every dedicated database)
-- Phase 5B (homework and assignments):
--   * edu.homework: homework or an assignment set for one school section or coaching batch and one subject,
--     with instructions, a deadline, optional maximum marks and whether late submissions are accepted.
--   * edu.homework_submissions: one row per student and homework (submitted, reviewed or returned for redo),
--     with the answer text, lateness, marks and feedback. Students without a row have not submitted yet.
--   * edu.homework_files: attachments of a homework (set by staff) or of a submission. Bytes live in object
--     storage under server-generated keys; only metadata is stored here.

-- ---------------------------------------------------------------------------
-- Homework and assignments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.homework (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id         UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  section_id           UUID,
  batch_id             UUID,
  subject_id           UUID NOT NULL,
  kind                 TEXT NOT NULL DEFAULT 'HOMEWORK' CHECK (kind IN ('HOMEWORK', 'ASSIGNMENT')),
  title                TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  instructions         TEXT CHECK (instructions IS NULL OR char_length(instructions) <= 5000),
  assigned_on          DATE NOT NULL,
  due_at               TIMESTAMPTZ NOT NULL,
  max_marks            NUMERIC(6, 2) CHECK (max_marks IS NULL OR (max_marks > 0 AND max_marks <= 1000)),
  allow_late           BOOLEAN NOT NULL DEFAULT false,
  status               TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  created_by_member_id UUID NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by           TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  CONSTRAINT homework_one_group CHECK ((section_id IS NULL) <> (batch_id IS NULL)),
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_homework_section ON edu.homework (institute_id, section_id, due_at)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_homework_batch ON edu.homework (institute_id, batch_id, due_at)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_homework_creator ON edu.homework (institute_id, created_by_member_id, due_at)
  WHERE deleted_at IS NULL;

SELECT edu.apply_tenant_rls('homework');
SELECT edu.apply_branch_scope('homework', ARRAY['sections:section_id', 'batches:batch_id']);
DROP TRIGGER IF EXISTS trg_homework_updated_at ON edu.homework;
CREATE TRIGGER trg_homework_updated_at BEFORE UPDATE ON edu.homework
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Submissions (one per student and homework)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.homework_submissions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  homework_id  UUID NOT NULL,
  student_id   UUID NOT NULL,
  status       TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'REVIEWED', 'RETURNED')),
  answer_text  TEXT CHECK (answer_text IS NULL OR char_length(answer_text) <= 5000),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_late      BOOLEAN NOT NULL DEFAULT false,
  recorded_by  TEXT NOT NULL CHECK (char_length(recorded_by) BETWEEN 3 AND 120),
  marks        NUMERIC(6, 2) CHECK (marks IS NULL OR marks >= 0),
  feedback     TEXT CHECK (feedback IS NULL OR char_length(feedback) <= 2000),
  reviewed_at  TIMESTAMPTZ,
  reviewed_by  TEXT CHECK (reviewed_by IS NULL OR char_length(reviewed_by) BETWEEN 3 AND 120),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, homework_id, student_id),
  CONSTRAINT homework_submissions_review CHECK (status = 'SUBMITTED' OR reviewed_at IS NOT NULL),
  FOREIGN KEY (institute_id, homework_id) REFERENCES edu.homework(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_homework_submissions_student ON edu.homework_submissions (institute_id, student_id);
CREATE INDEX IF NOT EXISTS idx_homework_submissions_pending ON edu.homework_submissions (institute_id, homework_id)
  WHERE status = 'SUBMITTED';

SELECT edu.apply_tenant_rls('homework_submissions');
SELECT edu.apply_branch_scope('homework_submissions', ARRAY['homework:homework_id']);
DROP TRIGGER IF EXISTS trg_homework_submissions_updated_at ON edu.homework_submissions;
CREATE TRIGGER trg_homework_submissions_updated_at BEFORE UPDATE ON edu.homework_submissions
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Files (homework attachments and submission uploads)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.homework_files (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  homework_id   UUID NOT NULL,
  submission_id UUID,
  file_name     TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  storage_key   TEXT NOT NULL UNIQUE CHECK (char_length(storage_key) BETWEEN 10 AND 300),
  content_type  TEXT NOT NULL CHECK (char_length(content_type) BETWEEN 3 AND 120),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256        TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by   TEXT NOT NULL CHECK (char_length(uploaded_by) BETWEEN 3 AND 120),
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, homework_id) REFERENCES edu.homework(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, submission_id) REFERENCES edu.homework_submissions(institute_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_homework_files_owner ON edu.homework_files (institute_id, homework_id, submission_id)
  WHERE deleted_at IS NULL;

SELECT edu.apply_tenant_rls('homework_files');
SELECT edu.apply_branch_scope('homework_files', ARRAY['homework:homework_id']);
DROP TRIGGER IF EXISTS trg_homework_files_updated_at ON edu.homework_files;
CREATE TRIGGER trg_homework_files_updated_at BEFORE UPDATE ON edu.homework_files
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();
