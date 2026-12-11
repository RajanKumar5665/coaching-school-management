-- tenant/0018_student_portal.sql
-- Phase 9: student application.
--   * edu.notices: notice board. A notice goes to every student of one branch (or, with branch_id NULL, of
--     every branch), or to one class, section, course or batch. Staff archive notices; nothing is deleted.
--   * edu.student_portal_state: per student, when the notification list was last opened (unread count).
--   * edu.ai_question_generations: questions drafted by the AI from an uploaded PDF, for the question bank
--     (BANK, staff) or for a student's own ungraded practice (PRACTICE). The PDF itself is not kept; the row
--     keeps its name, size and hash, the drafted questions, the model and the token usage. Rows are never
--     deleted; once written only the practice answers (once) and the saved-to-bank markers change.

-- ---------------------------------------------------------------------------
-- Notice board
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.notices (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id         UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  branch_id            UUID,
  audience             TEXT NOT NULL CHECK (audience IN ('ALL', 'STANDARD', 'SECTION', 'COURSE', 'BATCH')),
  standard_id          UUID,
  section_id           UUID,
  course_id            UUID,
  batch_id             UUID,
  title                TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 150),
  body                 TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  pinned               BOOLEAN NOT NULL DEFAULT false,
  publish_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_on           DATE,
  status               TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('PUBLISHED', 'ARCHIVED')),
  created_by_member_id UUID,
  created_by           TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT notices_target CHECK (
    (audience = 'ALL'      AND standard_id IS NULL AND section_id IS NULL AND course_id IS NULL AND batch_id IS NULL) OR
    (audience = 'STANDARD' AND standard_id IS NOT NULL AND section_id IS NULL AND course_id IS NULL AND batch_id IS NULL) OR
    (audience = 'SECTION'  AND section_id IS NOT NULL AND standard_id IS NULL AND course_id IS NULL AND batch_id IS NULL) OR
    (audience = 'COURSE'   AND course_id IS NOT NULL AND standard_id IS NULL AND section_id IS NULL AND batch_id IS NULL) OR
    (audience = 'BATCH'    AND batch_id IS NOT NULL AND standard_id IS NULL AND section_id IS NULL AND course_id IS NULL)
  ),
  -- A class-wide notice belongs to the class's branch (set by the service from the target).
  CONSTRAINT notices_target_branch CHECK (audience = 'ALL' OR branch_id IS NOT NULL),
  FOREIGN KEY (institute_id, branch_id) REFERENCES edu.branches(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_notices_feed ON edu.notices (institute_id, publish_at DESC) WHERE status = 'PUBLISHED';

SELECT edu.apply_tenant_rls('notices');
-- Same branch rule as the calendar: a branch's notices are visible in that branch, institute-wide ones
-- (branch_id NULL) everywhere, but only members with every branch in scope may write institute-wide ones.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = 'notices' AND policyname = 'notices_branch_scope') THEN
    CREATE POLICY notices_branch_scope ON edu.notices AS RESTRICTIVE FOR ALL TO edu_app
      USING (branch_id IS NULL OR edu.branch_visible(branch_id))
      WITH CHECK (
        CASE WHEN branch_id IS NULL
             THEN COALESCE(current_setting('app.branch_scope', true), '') IN ('', '*')
             ELSE edu.branch_visible(branch_id)
        END
      );
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_notices_updated_at ON edu.notices;
CREATE TRIGGER trg_notices_updated_at BEFORE UPDATE ON edu.notices
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Audience and target never change (archive and post a new notice instead); archived notices stay archived.
CREATE OR REPLACE FUNCTION edu.notices_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW.audience IS DISTINCT FROM OLD.audience OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.standard_id IS DISTINCT FROM OLD.standard_id OR NEW.section_id IS DISTINCT FROM OLD.section_id
     OR NEW.course_id IS DISTINCT FROM OLD.course_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'The audience of a notice cannot change.' USING ERRCODE = 'ED001';
  END IF;
  IF OLD.status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'An archived notice cannot change.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS trg_notices_guard ON edu.notices;
CREATE TRIGGER trg_notices_guard BEFORE UPDATE ON edu.notices
  FOR EACH ROW EXECUTE FUNCTION edu.notices_guard();

-- ---------------------------------------------------------------------------
-- Student portal state (notification list last opened)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.student_portal_state (
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id             UUID NOT NULL,
  notifications_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_id, student_id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id)
);
SELECT edu.apply_tenant_rls('student_portal_state');
SELECT edu.apply_branch_scope('student_portal_state', ARRAY['students:student_id']);
DROP TRIGGER IF EXISTS trg_student_portal_state_updated_at ON edu.student_portal_state;
CREATE TRIGGER trg_student_portal_state_updated_at BEFORE UPDATE ON edu.student_portal_state
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- AI question generations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.ai_question_generations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  purpose           TEXT NOT NULL CHECK (purpose IN ('BANK', 'PRACTICE')),
  subject_id        UUID,
  student_id        UUID,
  requested_by      UUID NOT NULL,
  file_name         TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  file_bytes        INTEGER NOT NULL CHECK (file_bytes > 0),
  file_sha256       TEXT NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  params            JSONB NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  title             TEXT CHECK (title IS NULL OR char_length(title) <= 200),
  questions         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(questions) = 'array'),
  model             TEXT,
  input_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  error_code        TEXT,
  saved_indexes     INTEGER[] NOT NULL DEFAULT '{}',
  answers           JSONB,
  score             NUMERIC(8, 2),
  max_score         NUMERIC(8, 2),
  submitted_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT ai_generations_owner CHECK (
    (purpose = 'BANK' AND subject_id IS NOT NULL AND student_id IS NULL) OR
    (purpose = 'PRACTICE' AND student_id IS NOT NULL)
  ),
  CONSTRAINT ai_generations_failure CHECK ((status = 'FAILED') = (error_code IS NOT NULL)),
  CONSTRAINT ai_generations_practice CHECK (
    (submitted_at IS NULL AND answers IS NULL AND score IS NULL AND max_score IS NULL) OR
    (purpose = 'PRACTICE' AND status = 'SUCCEEDED' AND submitted_at IS NOT NULL AND answers IS NOT NULL
      AND score IS NOT NULL AND max_score IS NOT NULL)
  ),
  CONSTRAINT ai_generations_saved CHECK (purpose = 'BANK' OR cardinality(saved_indexes) = 0),
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_ai_generations_usage ON edu.ai_question_generations (institute_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_generations_student ON edu.ai_question_generations (institute_id, student_id, created_at DESC)
  WHERE student_id IS NOT NULL;

SELECT edu.apply_tenant_rls('ai_question_generations', 'SELECT, INSERT, UPDATE');
SELECT edu.apply_branch_scope('ai_question_generations', ARRAY['students:student_id', 'subjects:subject_id', 'anchor']);

-- What was generated never changes. A practice quiz is submitted once; questions saved to the bank are
-- only ever added to saved_indexes.
CREATE OR REPLACE FUNCTION edu.ai_question_generations_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AI question generations cannot be deleted.' USING ERRCODE = 'ED001';
  END IF;
  IF NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
     OR NEW.student_id IS DISTINCT FROM OLD.student_id OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.file_name IS DISTINCT FROM OLD.file_name OR NEW.file_bytes IS DISTINCT FROM OLD.file_bytes
     OR NEW.file_sha256 IS DISTINCT FROM OLD.file_sha256 OR NEW.params IS DISTINCT FROM OLD.params
     OR NEW.status IS DISTINCT FROM OLD.status OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.questions IS DISTINCT FROM OLD.questions OR NEW.model IS DISTINCT FROM OLD.model
     OR NEW.input_tokens IS DISTINCT FROM OLD.input_tokens OR NEW.output_tokens IS DISTINCT FROM OLD.output_tokens
     OR NEW.error_code IS DISTINCT FROM OLD.error_code OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A generated question set cannot change.' USING ERRCODE = 'ED001';
  END IF;
  IF OLD.submitted_at IS NOT NULL AND (NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
     OR NEW.answers IS DISTINCT FROM OLD.answers OR NEW.score IS DISTINCT FROM OLD.score
     OR NEW.max_score IS DISTINCT FROM OLD.max_score) THEN
    RAISE EXCEPTION 'This practice quiz is already submitted.' USING ERRCODE = 'ED001';
  END IF;
  IF NOT (NEW.saved_indexes @> OLD.saved_indexes) THEN
    RAISE EXCEPTION 'Questions saved to the bank stay marked as saved.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS trg_ai_question_generations_guard ON edu.ai_question_generations;
CREATE TRIGGER trg_ai_question_generations_guard BEFORE UPDATE OR DELETE ON edu.ai_question_generations
  FOR EACH ROW EXECUTE FUNCTION edu.ai_question_generations_guard();
