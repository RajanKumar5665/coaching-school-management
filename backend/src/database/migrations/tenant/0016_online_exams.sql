-- tenant/0016_online_exams.sql  (main + every dedicated database)
-- Phase 7B (online exams):
--   * edu.questions: the question bank, per subject. Single choice, multiple choice, true/false or numeric,
--     with marks, negative marks for a wrong answer, difficulty and an optional explanation.
--   * edu.exam_papers gains a mode (OFFLINE or ONLINE) and, for online papers, a duration, an answer window
--     and question shuffling.
--   * edu.exam_paper_questions: the questions of an online paper, copied from the bank when added, so later
--     bank edits never change a paper students may already be taking. Frozen once anyone has started.
--   * edu.exam_attempts: one attempt per student and online paper with a server deadline (the earlier of
--     start + duration and the window's close) and the auto-graded score.
--   * edu.exam_attempt_answers: the latest saved answer per question. The database refuses answers to a
--     submitted attempt or after the deadline.

-- ---------------------------------------------------------------------------
-- Question bank
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.questions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id         UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  subject_id           UUID NOT NULL,
  question_type        TEXT NOT NULL CHECK (question_type IN ('SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'NUMERIC')),
  text                 TEXT NOT NULL CHECK (char_length(text) BETWEEN 3 AND 4000),
  options              JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  answer               JSONB NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
  explanation          TEXT CHECK (explanation IS NULL OR char_length(explanation) <= 2000),
  marks                NUMERIC(5, 2) NOT NULL DEFAULT 1 CHECK (marks > 0 AND marks <= 100),
  negative_marks       NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0 AND negative_marks <= marks),
  difficulty           TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (difficulty IN ('EASY', 'MEDIUM', 'HARD')),
  topic                TEXT CHECK (topic IS NULL OR char_length(topic) <= 120),
  is_active            BOOLEAN NOT NULL DEFAULT true,
  created_by_member_id UUID NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT questions_choice_options CHECK (
    (question_type IN ('SINGLE', 'MULTIPLE') AND jsonb_array_length(options) BETWEEN 2 AND 8)
    OR (question_type IN ('TRUE_FALSE', 'NUMERIC') AND jsonb_array_length(options) = 0)),
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_questions_subject ON edu.questions (institute_id, subject_id, created_at DESC);

SELECT edu.apply_tenant_rls('questions');
SELECT edu.apply_branch_scope('questions', ARRAY['subjects:subject_id']);
DROP TRIGGER IF EXISTS trg_questions_updated_at ON edu.questions;
CREATE TRIGGER trg_questions_updated_at BEFORE UPDATE ON edu.questions
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Online papers
-- ---------------------------------------------------------------------------
ALTER TABLE edu.exam_papers
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'OFFLINE',
  ADD COLUMN IF NOT EXISTS duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS opens_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closes_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_papers_mode') THEN
    ALTER TABLE edu.exam_papers ADD CONSTRAINT exam_papers_mode CHECK (mode IN ('OFFLINE', 'ONLINE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_papers_online_settings') THEN
    ALTER TABLE edu.exam_papers ADD CONSTRAINT exam_papers_online_settings CHECK (
      (mode = 'OFFLINE' AND duration_minutes IS NULL AND opens_at IS NULL AND closes_at IS NULL)
      OR (mode = 'ONLINE' AND duration_minutes BETWEEN 1 AND 600 AND opens_at IS NOT NULL
          AND closes_at > opens_at));
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Questions of an online paper (copied from the bank)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exam_paper_questions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id   UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  paper_id       UUID NOT NULL,
  question_id    UUID NOT NULL,
  position       INTEGER NOT NULL CHECK (position BETWEEN 1 AND 500),
  question_type  TEXT NOT NULL CHECK (question_type IN ('SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'NUMERIC')),
  text           TEXT NOT NULL,
  options        JSONB NOT NULL,
  answer         JSONB NOT NULL,
  explanation    TEXT,
  marks          NUMERIC(5, 2) NOT NULL CHECK (marks > 0),
  negative_marks NUMERIC(5, 2) NOT NULL CHECK (negative_marks >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, paper_id, question_id),
  FOREIGN KEY (institute_id, paper_id) REFERENCES edu.exam_papers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, question_id) REFERENCES edu.questions(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_exam_paper_questions_paper ON edu.exam_paper_questions (institute_id, paper_id, position);

SELECT edu.apply_tenant_rls('exam_paper_questions', 'SELECT, INSERT, UPDATE, DELETE');
SELECT edu.apply_branch_scope('exam_paper_questions', ARRAY['exam_papers:paper_id']);

-- ---------------------------------------------------------------------------
-- Attempts and answers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.exam_attempts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id   UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  exam_id        UUID NOT NULL,
  paper_id       UUID NOT NULL,
  student_id     UUID NOT NULL,
  question_order UUID[] NOT NULL,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  deadline_at    TIMESTAMPTZ NOT NULL,
  status         TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'SUBMITTED')),
  submitted_at   TIMESTAMPTZ,
  auto_submitted BOOLEAN NOT NULL DEFAULT false,
  score          NUMERIC(7, 2),
  correct_count  INTEGER CHECK (correct_count IS NULL OR correct_count >= 0),
  wrong_count    INTEGER CHECK (wrong_count IS NULL OR wrong_count >= 0),
  unanswered     INTEGER CHECK (unanswered IS NULL OR unanswered >= 0),
  ip_address     INET,
  version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, paper_id, student_id),
  CONSTRAINT exam_attempts_deadline CHECK (deadline_at > started_at),
  CONSTRAINT exam_attempts_submitted CHECK (
    (status = 'IN_PROGRESS' AND submitted_at IS NULL AND score IS NULL)
    OR (status = 'SUBMITTED' AND submitted_at IS NOT NULL AND score IS NOT NULL)),
  FOREIGN KEY (institute_id, exam_id) REFERENCES edu.exams(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, paper_id) REFERENCES edu.exam_papers(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_open ON edu.exam_attempts (institute_id, deadline_at)
  WHERE status = 'IN_PROGRESS';

SELECT edu.apply_tenant_rls('exam_attempts');
SELECT edu.apply_branch_scope('exam_attempts', ARRAY['exams:exam_id']);
DROP TRIGGER IF EXISTS trg_exam_attempts_updated_at ON edu.exam_attempts;
CREATE TRIGGER trg_exam_attempts_updated_at BEFORE UPDATE ON edu.exam_attempts
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- A submitted attempt never changes.
CREATE OR REPLACE FUNCTION edu.exam_attempts_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF OLD.status = 'SUBMITTED' THEN
    RAISE EXCEPTION 'A submitted attempt cannot change.' USING ERRCODE = 'ED001';
  END IF;
  IF NEW.deadline_at IS DISTINCT FROM OLD.deadline_at OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.question_order IS DISTINCT FROM OLD.question_order THEN
    RAISE EXCEPTION 'The start, deadline and question order of an attempt are fixed.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_attempts_guard ON edu.exam_attempts;
CREATE TRIGGER trg_exam_attempts_guard BEFORE UPDATE ON edu.exam_attempts
  FOR EACH ROW EXECUTE FUNCTION edu.exam_attempts_guard();

CREATE TABLE IF NOT EXISTS edu.exam_attempt_answers (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  attempt_id        UUID NOT NULL,
  paper_question_id UUID NOT NULL,
  answer            JSONB NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
  saved_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, attempt_id, paper_question_id),
  FOREIGN KEY (institute_id, attempt_id) REFERENCES edu.exam_attempts(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, paper_question_id) REFERENCES edu.exam_paper_questions(institute_id, id)
);

SELECT edu.apply_tenant_rls('exam_attempt_answers');
SELECT edu.apply_branch_scope('exam_attempt_answers', ARRAY['exam_attempts:attempt_id']);

-- Answers are accepted only for an attempt in progress, before its server deadline, and only for a
-- question of the attempt's paper.
CREATE OR REPLACE FUNCTION edu.exam_attempt_answers_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_attempt edu.exam_attempts%ROWTYPE;
BEGIN
  SELECT * INTO v_attempt FROM edu.exam_attempts
   WHERE institute_id = NEW.institute_id AND id = NEW.attempt_id;
  IF v_attempt.status IS DISTINCT FROM 'IN_PROGRESS' OR clock_timestamp() > v_attempt.deadline_at THEN
    RAISE EXCEPTION 'The attempt is over; answers can no longer change.' USING ERRCODE = 'ED001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM edu.exam_paper_questions q
                  WHERE q.institute_id = NEW.institute_id AND q.id = NEW.paper_question_id
                    AND q.paper_id = v_attempt.paper_id) THEN
    RAISE EXCEPTION 'The question is not part of this attempt.' USING ERRCODE = '23514';
  END IF;
  NEW.saved_at := clock_timestamp();
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_attempt_answers_guard ON edu.exam_attempt_answers;
CREATE TRIGGER trg_exam_attempt_answers_guard BEFORE INSERT OR UPDATE ON edu.exam_attempt_answers
  FOR EACH ROW EXECUTE FUNCTION edu.exam_attempt_answers_guard();

-- A paper's questions are frozen once any student has started it.
CREATE OR REPLACE FUNCTION edu.exam_paper_questions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_paper UUID := COALESCE(NEW.paper_id, OLD.paper_id);
  v_institute UUID := COALESCE(NEW.institute_id, OLD.institute_id);
BEGIN
  IF EXISTS (SELECT 1 FROM edu.exam_attempts a WHERE a.institute_id = v_institute AND a.paper_id = v_paper) THEN
    RAISE EXCEPTION 'Students have started this paper; its questions are frozen.' USING ERRCODE = 'ED001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$fn$;

DROP TRIGGER IF EXISTS trg_exam_paper_questions_guard ON edu.exam_paper_questions;
CREATE TRIGGER trg_exam_paper_questions_guard BEFORE INSERT OR UPDATE OR DELETE ON edu.exam_paper_questions
  FOR EACH ROW EXECUTE FUNCTION edu.exam_paper_questions_guard();
