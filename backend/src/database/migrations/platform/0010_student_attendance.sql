-- 0010_student_attendance.sql
-- Phase 3: daily student attendance (kept separate from staff attendance) and correction requests.

CREATE TYPE edu.student_attendance_status AS ENUM ('PRESENT', 'ABSENT', 'LATE');

CREATE TABLE edu.student_attendance (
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
CREATE INDEX idx_student_attendance_section_date ON edu.student_attendance (institute_id, section_id, attendance_date);
CREATE INDEX idx_student_attendance_batch_date ON edu.student_attendance (institute_id, batch_id, attendance_date);

CREATE TABLE edu.student_attendance_corrections (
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
CREATE UNIQUE INDEX idx_attendance_corrections_open ON edu.student_attendance_corrections (institute_id, attendance_id)
  WHERE status = 'PENDING';

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['student_attendance', 'student_attendance_corrections']) AS t;
