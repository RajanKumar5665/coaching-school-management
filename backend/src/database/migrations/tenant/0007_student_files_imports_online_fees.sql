-- tenant/0007_student_files_imports_online_fees.sql  (main and dedicated databases)
-- Phase 3 completion: student photos and documents (bytes in private object storage, only metadata
-- here), bulk student import jobs (database job table; BullMQ is deferred with Redis), and online fee
-- payment orders (Razorpay). Idempotent like tenant 0006 so main and dedicated stay identical.

DO $$
BEGIN
  IF to_regtype('edu.student_document_type') IS NULL THEN
    CREATE TYPE edu.student_document_type AS ENUM (
      'PHOTO', 'BIRTH_CERTIFICATE', 'TRANSFER_CERTIFICATE', 'ID_PROOF', 'MARKSHEET', 'OTHER'
    );
  END IF;
  IF to_regtype('edu.import_job_status') IS NULL THEN
    CREATE TYPE edu.import_job_status AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');
  END IF;
  IF to_regtype('edu.fee_order_status') IS NULL THEN
    CREATE TYPE edu.fee_order_status AS ENUM ('CREATED', 'PAID', 'FAILED');
  END IF;
END
$$;

-- Student documents ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.student_documents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id    UUID NOT NULL,
  document_type edu.student_document_type NOT NULL,
  title         TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  storage_key   TEXT NOT NULL CHECK (char_length(storage_key) BETWEEN 20 AND 300),
  content_type  TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256        TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by   UUID NOT NULL,
  deleted_at    TIMESTAMPTZ,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, storage_key),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, uploaded_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT student_documents_photo_is_image CHECK (document_type <> 'PHOTO' OR content_type LIKE 'image/%')
);
CREATE INDEX IF NOT EXISTS idx_student_documents_student
  ON edu.student_documents (institute_id, student_id, created_at DESC) WHERE deleted_at IS NULL;
-- At most one live photo per student; replacing a photo archives the old one in the same transaction.
CREATE UNIQUE INDEX IF NOT EXISTS idx_student_documents_one_photo
  ON edu.student_documents (institute_id, student_id) WHERE document_type = 'PHOTO' AND deleted_at IS NULL;

-- Student import jobs -------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.student_import_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id  UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  file_name     TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  storage_key   TEXT NOT NULL CHECK (char_length(storage_key) BETWEEN 20 AND 300),
  status        edu.import_job_status NOT NULL DEFAULT 'QUEUED',
  total_rows    INTEGER CHECK (total_rows IS NULL OR total_rows BETWEEN 0 AND 1000),
  imported_rows INTEGER NOT NULL DEFAULT 0 CHECK (imported_rows >= 0),
  errors        JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(errors) = 'array'),
  attempts      INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  locked_until  TIMESTAMPTZ,
  created_by    UUID NOT NULL,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, created_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT student_import_jobs_finished CHECK ((status IN ('COMPLETED', 'FAILED')) = (finished_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_student_import_jobs_recent ON edu.student_import_jobs (institute_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_student_import_jobs_due
  ON edu.student_import_jobs (status, locked_until) WHERE status IN ('QUEUED', 'PROCESSING');

-- Online fee payment orders --------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.fee_payment_orders (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  invoice_id             UUID NOT NULL,
  student_id             UUID NOT NULL,
  provider_order_id      TEXT NOT NULL UNIQUE CHECK (provider_order_id ~ '^[A-Za-z0-9_]{6,100}$'),
  amount_paise           edu.paise NOT NULL CHECK (amount_paise > 0),
  status                 edu.fee_order_status NOT NULL DEFAULT 'CREATED',
  payment_transaction_id UUID,
  failure_reason         TEXT CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 200),
  created_by             UUID,
  version                INTEGER NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, invoice_id) REFERENCES edu.invoices(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  FOREIGN KEY (institute_id, payment_transaction_id) REFERENCES edu.payment_transactions(institute_id, id),
  FOREIGN KEY (institute_id, created_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT fee_payment_orders_paid CHECK ((status = 'PAID') = (payment_transaction_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fee_payment_orders_invoice ON edu.fee_payment_orders (institute_id, invoice_id);

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['student_documents', 'student_import_jobs', 'fee_payment_orders']) AS t;
