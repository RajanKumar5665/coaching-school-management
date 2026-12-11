-- tenant/0011_academic_planning.sql  (main + every dedicated database)
-- Phase 5A (academic management):
--   * sections.class_teacher_id: one class teacher per section, and a teacher leads at most one section.
--   * edu.timetable_entries: weekly periods for a school section or a coaching batch (batch schedule), with
--     subject, teacher and room. Overlaps (same class, same teacher, same room) are refused by the service
--     under a per-institute advisory lock.
--   * edu.calendar_events: academic calendar (holidays, vacations, exams, events, meetings) for one branch or,
--     with branch_id NULL, every branch. Holidays and vacations block attendance marking.
--   * edu.student_promotions: append-only history of promotions, detentions and graduations.

-- ---------------------------------------------------------------------------
-- Class teachers
-- ---------------------------------------------------------------------------
ALTER TABLE edu.sections ADD COLUMN IF NOT EXISTS class_teacher_id UUID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sections_class_teacher_fk') THEN
    ALTER TABLE edu.sections
      ADD CONSTRAINT sections_class_teacher_fk FOREIGN KEY (institute_id, class_teacher_id)
      REFERENCES edu.teachers(institute_id, id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sections_class_teacher
  ON edu.sections (institute_id, class_teacher_id)
  WHERE class_teacher_id IS NOT NULL AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Timetable (school sections) and batch schedules (coaching batches)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.timetable_entries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  section_id   UUID,
  batch_id     UUID,
  day_of_week  SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  starts_at    TIME NOT NULL,
  ends_at      TIME NOT NULL,
  subject_id   UUID NOT NULL,
  teacher_id   UUID,
  room         TEXT CHECK (room IS NULL OR char_length(room) BETWEEN 1 AND 40),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by   TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT timetable_entries_one_group CHECK ((section_id IS NULL) <> (batch_id IS NULL)),
  CONSTRAINT timetable_entries_times CHECK (ends_at > starts_at),
  FOREIGN KEY (institute_id, section_id) REFERENCES edu.sections(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, subject_id) REFERENCES edu.subjects(institute_id, id),
  FOREIGN KEY (institute_id, teacher_id) REFERENCES edu.teachers(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_section ON edu.timetable_entries (institute_id, section_id, day_of_week);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_batch ON edu.timetable_entries (institute_id, batch_id, day_of_week);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_teacher ON edu.timetable_entries (institute_id, teacher_id, day_of_week);

SELECT edu.apply_tenant_rls('timetable_entries', 'SELECT, INSERT, UPDATE, DELETE');
SELECT edu.apply_branch_scope('timetable_entries', ARRAY['sections:section_id', 'batches:batch_id']);
DROP TRIGGER IF EXISTS trg_timetable_entries_updated_at ON edu.timetable_entries;
CREATE TRIGGER trg_timetable_entries_updated_at BEFORE UPDATE ON edu.timetable_entries
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Academic calendar
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.calendar_events (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  branch_id           UUID,
  academic_session_id UUID,
  title               TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 120),
  kind                TEXT NOT NULL CHECK (kind IN ('HOLIDAY', 'VACATION', 'EXAM', 'EVENT', 'MEETING', 'OTHER')),
  starts_on           DATE NOT NULL,
  ends_on             DATE NOT NULL,
  description         TEXT CHECK (description IS NULL OR char_length(description) <= 1000),
  version             INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by          TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at          TIMESTAMPTZ,
  UNIQUE (institute_id, id),
  CONSTRAINT calendar_events_dates CHECK (ends_on >= starts_on AND ends_on - starts_on <= 366),
  FOREIGN KEY (institute_id, branch_id) REFERENCES edu.branches(institute_id, id),
  FOREIGN KEY (institute_id, academic_session_id) REFERENCES edu.academic_sessions(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_dates ON edu.calendar_events (institute_id, starts_on, ends_on)
  WHERE deleted_at IS NULL;

SELECT edu.apply_tenant_rls('calendar_events');
-- Branch scope: a branch's events are visible to that branch; institute-wide events (branch_id NULL) to all,
-- but only members with every branch in scope may write them.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = 'calendar_events' AND policyname = 'calendar_events_branch_scope') THEN
    CREATE POLICY calendar_events_branch_scope ON edu.calendar_events AS RESTRICTIVE FOR ALL TO edu_app
      USING (branch_id IS NULL OR edu.branch_visible(branch_id))
      WITH CHECK (
        CASE WHEN branch_id IS NULL
             THEN COALESCE(current_setting('app.branch_scope', true), '') IN ('', '*')
             ELSE edu.branch_visible(branch_id)
        END
      );
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_calendar_events_updated_at ON edu.calendar_events;
CREATE TRIGGER trg_calendar_events_updated_at BEFORE UPDATE ON edu.calendar_events
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Promotion history (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.student_promotions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id       UUID NOT NULL,
  action           TEXT NOT NULL CHECK (action IN ('PROMOTED', 'DETAINED', 'GRADUATED')),
  from_session_id  UUID,
  from_standard_id UUID,
  from_section_id  UUID,
  to_session_id    UUID,
  to_standard_id   UUID,
  to_section_id    UUID,
  created_by       TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 3 AND 120),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  CONSTRAINT student_promotions_target CHECK (
    (action = 'GRADUATED' AND to_section_id IS NULL) OR
    (action <> 'GRADUATED' AND to_session_id IS NOT NULL AND to_section_id IS NOT NULL AND to_standard_id IS NOT NULL)
  ),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, from_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, from_standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, from_section_id) REFERENCES edu.sections(institute_id, id),
  FOREIGN KEY (institute_id, to_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, to_standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, to_section_id) REFERENCES edu.sections(institute_id, id)
);
-- A student leaves a session once (promoted, detained or graduated).
CREATE UNIQUE INDEX IF NOT EXISTS idx_student_promotions_once
  ON edu.student_promotions (institute_id, student_id, from_session_id) WHERE from_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_student_promotions_student ON edu.student_promotions (institute_id, student_id, created_at);

SELECT edu.apply_tenant_rls('student_promotions', 'SELECT, INSERT');
SELECT edu.apply_branch_scope('student_promotions', ARRAY['students:student_id']);
