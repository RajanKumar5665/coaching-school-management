-- tenant/0015_examinations.sql  (main + every dedicated database)
-- Phase 7A (offline examinations and results):
--   * edu.grading_scales / edu.grading_scale_bands: institute-wide grade bands by percentage (A1 >= 91 ...).
--   * edu.exams: one exam for a school class (every section) or a coaching course (optionally one batch),
--     moving DRAFT -> MARKS_ENTRY -> REVIEW -> PUBLISHED. Only a DRAFT exam may be deleted.
--   * edu.exam_papers: one paper per subject, with date, maximum and pass marks.
--   * edu.exam_marks: one row per student and paper (marks or absent). The database refuses any change
--     unless the exam is in MARKS_ENTRY, and refuses marks above the paper's maximum.
--   * edu.exam_results: the frozen result of each student, written when the exam is published. Rows are
--     never updated except to mark a round superseded (when a publication is withdrawn), never deleted.
--     Each carries a random verification code printed on the marksheet.

-- ---------------------------------------------------------------------------
-- Grading scales
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.grading_scales (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  is_default   BOOLEAN NOT NULL DEFAULT false,
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_grading_scales_name ON edu.grading_scales (institute_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS idx_grading_scales_default ON edu.grading_scales (institute_id) WHERE is_default;

SELECT edu.apply_tenant_rls('grading_scales');
DROP TRIGGER IF EXISTS trg_grading_scales_updated_at ON edu.grading_scales;
CREATE TRIGGER trg_grading_scales_updated_at BEFORE UPDATE ON edu.grading_scales
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Bands are replaced as a whole when a scale is edited.
CREATE TABLE IF NOT EXISTS edu.grading_scale_bands (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  scale_id     UUID NOT NULL,
  grade        TEXT NOT NULL CHECK (char_length(grade) BETWEEN 1 AND 8),
  min_percent  NUMERIC(5, 2) NOT NULL CHECK (min_percent >= 0 AND min_percent <= 100),
  grade_point  NUMERIC(4, 2) CHECK (grade_point IS NULL OR (grade_point >= 0 AND grade_point <= 10)),
  remark       TEXT CHECK (remark IS NULL OR char_length(remark) <= 60),
  UNIQUE (institute_id, scale_id, min_percent),
  UNIQUE (institute_id, scale_id, grade),
  FOREIGN KEY (institute_id, scale_id) REFERENCES edu.grading_scales(institute_id, id) ON DELETE CASCADE
);

SELECT edu.apply_tenant_rls('grading_scale_bands', 'SELECT, INSERT, DELETE');

-- ---------------------------------------------------------------------------
-- Exams
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exams (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id         UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  academic_session_id  UUID,
  name                 TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  exam_type            TEXT NOT NULL DEFAULT 'TERM'
                       CHECK (exam_type IN ('UNIT_TEST', 'TERM', 'HALF_YEARLY', 'ANNUAL', 'MOCK', 'OTHER')),
  standard_id          UUID,
  course_id            UUID,
  batch_id             UUID,
  grading_scale_id     UUID,
  starts_on            DATE NOT NULL,
  ends_on              DATE NOT NULL,
  status               TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'MARKS_ENTRY', 'REVIEW', 'PUBLISHED')),
  result_note          TEXT CHECK (result_note IS NULL OR char_length(result_note) <= 500),
  publication_round    INTEGER NOT NULL DEFAULT 0 CHECK (publication_round >= 0),
  published_at         TIMESTAMPTZ,
  published_by         TEXT CHECK (published_by IS NULL OR char_length(published_by) BETWEEN 3 AND 120),
  created_by_member_id UUID NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  CONSTRAINT exams_one_target CHECK ((standard_id IS NULL) <> (course_id IS NULL)),
  CONSTRAINT exams_batch_needs_course CHECK (batch_id IS NULL OR course_id IS NOT NULL),
  CONSTRAINT exams_window CHECK (ends_on >= starts_on),
  CONSTRAINT exams_published CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL)),
  CONSTRAINT exams_draft_not_published CHECK (status <> 'DRAFT' OR publication_round = 0),
  FOREIGN KEY (institute_id, academic_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  FOREIGN KEY (institute_id, grading_scale_id) REFERENCES edu.grading_scales(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_exams_list ON edu.exams (institute_id, starts_on DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_exams_standard ON edu.exams (institute_id, standard_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_exams_course ON edu.exams (institute_id, course_id) WHERE deleted_at IS NULL;

SELECT edu.apply_tenant_rls('exams');
SELECT edu.apply_branch_scope('exams', ARRAY['standards:standard_id', 'courses:course_id']);
DROP TRIGGER IF EXISTS trg_exams_updated_at ON edu.exams;
CREATE TRIGGER trg_exams_updated_at BEFORE UPDATE ON edu.exams
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Papers (one per subject)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exam_papers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  exam_id       UUID NOT NULL,
  subject_id    UUID NOT NULL,
  exam_date     DATE,
  start_time    TIME,
  max_marks     NUMERIC(6, 2) NOT NULL CHECK (max_marks > 0 AND max_marks <= 1000),
  pass_marks    NUMERIC(6, 2) NOT NULL CHECK (pass_marks >= 0),
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 100),
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, exam_id, subject_id),
  CONSTRAINT exam_papers_pass_within_max CHECK (pass_marks <= max_marks),
  FOREIGN KEY (institute_id, exam_id) REFERENCES edu.exams(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id)
);

SELECT edu.apply_tenant_rls('exam_papers', 'SELECT, INSERT, UPDATE, DELETE');
SELECT edu.apply_branch_scope('exam_papers', ARRAY['exams:exam_id']);
DROP TRIGGER IF EXISTS trg_exam_papers_updated_at ON edu.exam_papers;
CREATE TRIGGER trg_exam_papers_updated_at BEFORE UPDATE ON edu.exam_papers
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Marks (one per student and paper)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exam_marks (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  exam_id      UUID NOT NULL,
  paper_id     UUID NOT NULL,
  student_id   UUID NOT NULL,
  marks        NUMERIC(6, 2) CHECK (marks IS NULL OR marks >= 0),
  is_absent    BOOLEAN NOT NULL DEFAULT false,
  remarks      TEXT CHECK (remarks IS NULL OR char_length(remarks) <= 200),
  entered_by   TEXT NOT NULL CHECK (char_length(entered_by) BETWEEN 3 AND 120),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, paper_id, student_id),
  CONSTRAINT exam_marks_value CHECK (is_absent = (marks IS NULL)),
  FOREIGN KEY (institute_id, exam_id) REFERENCES edu.exams(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, paper_id) REFERENCES edu.exam_papers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_exam_marks_exam ON edu.exam_marks (institute_id, exam_id, student_id);

SELECT edu.apply_tenant_rls('exam_marks');
SELECT edu.apply_branch_scope('exam_marks', ARRAY['exams:exam_id']);
DROP TRIGGER IF EXISTS trg_exam_marks_updated_at ON edu.exam_marks;
CREATE TRIGGER trg_exam_marks_updated_at BEFORE UPDATE ON edu.exam_marks
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Marks change only while the exam is open for marks entry, stay within the paper's maximum, and the
-- paper must belong to the same exam.
CREATE OR REPLACE FUNCTION edu.exam_marks_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_status TEXT;
  v_max    NUMERIC;
  v_exam   UUID;
BEGIN
  SELECT e.status INTO v_status
    FROM edu.exams e
   WHERE e.institute_id = NEW.institute_id AND e.id = NEW.exam_id;
  IF v_status IS DISTINCT FROM 'MARKS_ENTRY' THEN
    RAISE EXCEPTION 'Marks can only change while the exam is open for marks entry.' USING ERRCODE = 'ED001';
  END IF;
  SELECT p.max_marks, p.exam_id INTO v_max, v_exam
    FROM edu.exam_papers p
   WHERE p.institute_id = NEW.institute_id AND p.id = NEW.paper_id;
  IF v_exam IS DISTINCT FROM NEW.exam_id THEN
    RAISE EXCEPTION 'The paper does not belong to this exam.' USING ERRCODE = '23514';
  END IF;
  IF NEW.marks IS NOT NULL AND NEW.marks > v_max THEN
    RAISE EXCEPTION 'Marks (%) exceed the paper maximum (%).', NEW.marks, v_max USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_marks_guard ON edu.exam_marks;
CREATE TRIGGER trg_exam_marks_guard BEFORE INSERT OR UPDATE ON edu.exam_marks
  FOR EACH ROW EXECUTE FUNCTION edu.exam_marks_guard();

-- A paper's maximum may not drop below marks already entered for it.
CREATE OR REPLACE FUNCTION edu.exam_papers_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW.max_marks < OLD.max_marks AND EXISTS (
    SELECT 1 FROM edu.exam_marks m
     WHERE m.institute_id = NEW.institute_id AND m.paper_id = NEW.id AND m.marks > NEW.max_marks
  ) THEN
    RAISE EXCEPTION 'Some marks already entered exceed the new maximum.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_papers_guard ON edu.exam_papers;
CREATE TRIGGER trg_exam_papers_guard BEFORE UPDATE ON edu.exam_papers
  FOR EACH ROW EXECUTE FUNCTION edu.exam_papers_guard();

-- ---------------------------------------------------------------------------
-- Published results (frozen per publication round)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exam_results (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  exam_id           UUID NOT NULL,
  student_id        UUID NOT NULL,
  round             INTEGER NOT NULL CHECK (round >= 1),
  student_name      TEXT NOT NULL CHECK (char_length(student_name) BETWEEN 1 AND 150),
  student_code      TEXT NOT NULL,
  roll_number       TEXT,
  class_label       TEXT NOT NULL CHECK (char_length(class_label) BETWEEN 1 AND 200),
  total_marks       NUMERIC(8, 2) NOT NULL CHECK (total_marks >= 0),
  max_total         NUMERIC(8, 2) NOT NULL CHECK (max_total > 0),
  percentage        NUMERIC(5, 2) NOT NULL CHECK (percentage >= 0 AND percentage <= 100),
  grade             TEXT,
  outcome           TEXT NOT NULL CHECK (outcome IN ('PASS', 'FAIL', 'ABSENT')),
  rank              INTEGER CHECK (rank IS NULL OR rank >= 1),
  subjects          JSONB NOT NULL CHECK (jsonb_typeof(subjects) = 'array'),
  verification_code TEXT NOT NULL UNIQUE CHECK (verification_code ~ '^[A-Z2-9]{12}$'),
  published_at      TIMESTAMPTZ NOT NULL,
  published_by      TEXT NOT NULL CHECK (char_length(published_by) BETWEEN 3 AND 120),
  superseded_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, exam_id, student_id, round),
  FOREIGN KEY (institute_id, exam_id) REFERENCES edu.exams(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_exam_results_current ON edu.exam_results (institute_id, exam_id, rank)
  WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_exam_results_student ON edu.exam_results (institute_id, student_id)
  WHERE superseded_at IS NULL;

SELECT edu.apply_tenant_rls('exam_results', 'SELECT, INSERT, UPDATE');
SELECT edu.apply_branch_scope('exam_results', ARRAY['exams:exam_id']);

-- A published result never changes; the only permitted update stamps superseded_at once.
CREATE OR REPLACE FUNCTION edu.exam_results_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Published results cannot be deleted.' USING ERRCODE = 'ED001';
  END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at' - 'branch_id') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at' - 'branch_id')
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'Published results are immutable.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_results_guard ON edu.exam_results;
CREATE TRIGGER trg_exam_results_guard BEFORE UPDATE OR DELETE ON edu.exam_results
  FOR EACH ROW EXECUTE FUNCTION edu.exam_results_guard();
