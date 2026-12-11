-- tenant/0017_documents.sql  (main + every dedicated database)
-- Phase 8: issued documents.
--   * document_number_series: one counter per institute, document type and year (year 0 = never resets).
--   * issued_documents: certificates (transfer, bonafide, character, course completion) that go through
--     draft -> approval -> issue. An issued document is frozen (snapshot of the student and settings at
--     issue time); the only later change is cancellation, with a reason. Nothing is ever deleted.
--   * document_events: append-only history of every step (created, edited, submitted, approved, ...).
--   * marksheet_numbers: the document number given to a published exam result when its marksheet is
--     first printed. Results are immutable, so the number belongs to that result for good.

-- ---------------------------------------------------------------------------
-- Numbering
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.document_number_series (
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type ~ '^[A-Z_]{2,40}$'),
  series_year   INTEGER NOT NULL CHECK (series_year = 0 OR series_year BETWEEN 2000 AND 2200),
  last_value    BIGINT NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  PRIMARY KEY (institute_id, document_type, series_year)
);

SELECT edu.apply_tenant_rls('document_number_series');

-- Next number of a series; the row lock serialises concurrent issues, so numbers never repeat or skip
-- inside a committed transaction.
CREATE OR REPLACE FUNCTION edu.next_document_number(p_institute_id UUID, p_type TEXT, p_year INTEGER)
RETURNS BIGINT
LANGUAGE sql
AS $$
  INSERT INTO edu.document_number_series AS s (institute_id, document_type, series_year, last_value)
  VALUES (p_institute_id, p_type, p_year, 1)
  ON CONFLICT (institute_id, document_type, series_year) DO UPDATE SET last_value = s.last_value + 1
  RETURNING last_value;
$$;

-- ---------------------------------------------------------------------------
-- Certificates
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.issued_documents (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  document_type     TEXT NOT NULL CHECK (document_type IN (
    'TRANSFER_CERTIFICATE', 'BONAFIDE_CERTIFICATE', 'CHARACTER_CERTIFICATE', 'COURSE_COMPLETION_CERTIFICATE')),
  student_id        UUID NOT NULL,
  status            TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'ISSUED', 'CANCELLED')),
  details           JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  snapshot          JSONB CHECK (snapshot IS NULL OR jsonb_typeof(snapshot) = 'object'),
  document_number   TEXT CHECK (document_number IS NULL OR char_length(document_number) BETWEEN 1 AND 40),
  verification_code TEXT UNIQUE CHECK (verification_code IS NULL OR verification_code ~ '^[A-Z2-9]{12}$'),
  requested_by      UUID NOT NULL,
  submitted_at      TIMESTAMPTZ,
  decided_by        UUID,
  decided_at        TIMESTAMPTZ,
  decision_note     TEXT CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  issued_at         TIMESTAMPTZ,
  cancelled_by      UUID,
  cancelled_at      TIMESTAMPTZ,
  cancel_reason     TEXT CHECK (cancel_reason IS NULL OR char_length(cancel_reason) BETWEEN 3 AND 500),
  version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  -- Issued (and cancelled-after-issue) documents carry a number, code, snapshot and issue time; others none.
  CONSTRAINT issued_documents_issue_fields CHECK (
    (issued_at IS NULL AND document_number IS NULL AND verification_code IS NULL AND snapshot IS NULL)
    OR (issued_at IS NOT NULL AND document_number IS NOT NULL AND verification_code IS NOT NULL
        AND snapshot IS NOT NULL)),
  CONSTRAINT issued_documents_issued_state CHECK (status <> 'ISSUED' OR issued_at IS NOT NULL),
  CONSTRAINT issued_documents_open_state CHECK (status IN ('ISSUED', 'CANCELLED') OR issued_at IS NULL),
  CONSTRAINT issued_documents_cancel_fields CHECK (
    (status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_issued_documents_number
  ON edu.issued_documents (institute_id, document_type, document_number) WHERE document_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_issued_documents_student ON edu.issued_documents (institute_id, student_id);
CREATE INDEX IF NOT EXISTS idx_issued_documents_status ON edu.issued_documents (institute_id, status, created_at DESC);
-- A student has at most one transfer certificate that is not cancelled.
CREATE UNIQUE INDEX IF NOT EXISTS idx_issued_documents_one_tc
  ON edu.issued_documents (institute_id, student_id)
  WHERE document_type = 'TRANSFER_CERTIFICATE' AND status <> 'CANCELLED';

SELECT edu.apply_tenant_rls('issued_documents');
SELECT edu.apply_branch_scope('issued_documents', ARRAY['students:student_id']);

DROP TRIGGER IF EXISTS trg_issued_documents_updated_at ON edu.issued_documents;
CREATE TRIGGER trg_issued_documents_updated_at BEFORE UPDATE ON edu.issued_documents
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- Allowed steps:
--   DRAFT -> DRAFT (edit), PENDING_APPROVAL, ISSUED (issued directly by an approver), CANCELLED
--   PENDING_APPROVAL -> DRAFT (recalled), REJECTED, ISSUED, CANCELLED
--   REJECTED -> DRAFT (edit) , PENDING_APPROVAL, CANCELLED
--   ISSUED -> CANCELLED (only the cancellation fields change)
--   CANCELLED -> nothing
-- Details and the student change only while the document is a draft or rejected.
CREATE OR REPLACE FUNCTION edu.issued_documents_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_ok BOOLEAN;
  v_cancel_cols TEXT[] := ARRAY['status', 'cancelled_by', 'cancelled_at', 'cancel_reason', 'version', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Documents cannot be deleted; cancel them instead.' USING ERRCODE = 'ED001';
  END IF;

  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'A cancelled document cannot change.' USING ERRCODE = 'ED001';
  END IF;

  IF OLD.status = 'ISSUED' THEN
    IF NEW.status <> 'CANCELLED'
       OR (to_jsonb(NEW) - v_cancel_cols) IS DISTINCT FROM (to_jsonb(OLD) - v_cancel_cols) THEN
      RAISE EXCEPTION 'An issued document is final; it can only be cancelled.' USING ERRCODE = 'ED001';
    END IF;
    RETURN NEW;
  END IF;

  v_ok := CASE OLD.status
    WHEN 'DRAFT' THEN NEW.status IN ('DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'CANCELLED')
    WHEN 'PENDING_APPROVAL' THEN NEW.status IN ('DRAFT', 'REJECTED', 'ISSUED', 'CANCELLED')
    WHEN 'REJECTED' THEN NEW.status IN ('DRAFT', 'PENDING_APPROVAL', 'CANCELLED')
    ELSE false
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'A document cannot go from % to %.', OLD.status, NEW.status USING ERRCODE = 'ED001';
  END IF;

  IF OLD.status = 'PENDING_APPROVAL'
     AND (NEW.details IS DISTINCT FROM OLD.details OR NEW.student_id IS DISTINCT FROM OLD.student_id) THEN
    RAISE EXCEPTION 'A document waiting for approval cannot be edited; recall it first.' USING ERRCODE = 'ED001';
  END IF;
  IF NEW.student_id IS DISTINCT FROM OLD.student_id OR NEW.document_type IS DISTINCT FROM OLD.document_type
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
    RAISE EXCEPTION 'The student, type and requester of a document never change.' USING ERRCODE = 'ED001';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_issued_documents_guard ON edu.issued_documents;
CREATE TRIGGER trg_issued_documents_guard BEFORE UPDATE OR DELETE ON edu.issued_documents
  FOR EACH ROW EXECUTE FUNCTION edu.issued_documents_guard();

-- ---------------------------------------------------------------------------
-- History (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.document_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  document_id  UUID NOT NULL,
  action       TEXT NOT NULL CHECK (action IN (
    'CREATED', 'UPDATED', 'SUBMITTED', 'RECALLED', 'REJECTED', 'ISSUED', 'CANCELLED', 'DOWNLOADED')),
  from_status  TEXT,
  to_status    TEXT,
  actor_id     UUID NOT NULL,
  note         TEXT CHECK (note IS NULL OR char_length(note) <= 500),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (institute_id, document_id) REFERENCES edu.issued_documents(institute_id, id)
);
CREATE INDEX IF NOT EXISTS idx_document_events_document ON edu.document_events (institute_id, document_id, created_at);

SELECT edu.apply_tenant_rls('document_events', 'SELECT, INSERT');
SELECT edu.apply_branch_scope('document_events', ARRAY['issued_documents:document_id']);

-- ---------------------------------------------------------------------------
-- Marksheet numbers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.marksheet_numbers (
  institute_id    UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  exam_result_id  UUID NOT NULL,
  document_number TEXT NOT NULL CHECK (char_length(document_number) BETWEEN 1 AND 40),
  numbered_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  numbered_by     UUID NOT NULL,
  PRIMARY KEY (institute_id, exam_result_id),
  UNIQUE (institute_id, document_number),
  FOREIGN KEY (institute_id, exam_result_id) REFERENCES edu.exam_results(institute_id, id)
);

SELECT edu.apply_tenant_rls('marksheet_numbers', 'SELECT, INSERT');
SELECT edu.apply_branch_scope('marksheet_numbers', ARRAY['exam_results:exam_result_id']);
