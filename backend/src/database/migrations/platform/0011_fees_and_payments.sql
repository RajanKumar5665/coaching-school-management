-- 0011_fees_and_payments.sql
-- Phase 3: fee structures, installments, discounts, invoices, insert-only payments/receipts/refunds.

CREATE TYPE edu.invoice_status AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED');
CREATE TYPE edu.fee_payment_method AS ENUM ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD', 'RAZORPAY');
CREATE TYPE edu.discount_type AS ENUM ('FIXED', 'PERCENT');

CREATE TABLE edu.fee_structures (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name                TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  academic_session_id UUID,
  standard_id         UUID,
  course_id           UUID,
  total_paise         edu.paise NOT NULL CHECK (total_paise > 0),
  late_fee_paise      edu.paise NOT NULL DEFAULT 0,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, academic_session_id) REFERENCES edu.academic_sessions(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  CONSTRAINT fee_structures_single_target CHECK (standard_id IS NULL OR course_id IS NULL)
);
CREATE UNIQUE INDEX idx_fee_structures_name ON edu.fee_structures (institute_id, lower(name));

CREATE TABLE edu.fee_installments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  fee_structure_id UUID NOT NULL,
  sequence         INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 24),
  label            TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  due_date         DATE NOT NULL,
  amount_paise     edu.paise NOT NULL CHECK (amount_paise > 0),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, fee_structure_id, sequence),
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id) ON DELETE CASCADE
);

-- Installments must add up to the structure total; checked at commit so both can be inserted together.
CREATE OR REPLACE FUNCTION edu.check_fee_installment_total()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_structure_id UUID;
  v_total BIGINT;
  v_sum BIGINT;
BEGIN
  v_structure_id := COALESCE(NEW.fee_structure_id, OLD.fee_structure_id);
  SELECT total_paise INTO v_total FROM edu.fee_structures WHERE id = v_structure_id;
  IF v_total IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum(amount_paise), 0) INTO v_sum FROM edu.fee_installments WHERE fee_structure_id = v_structure_id;
  IF v_sum <> v_total THEN
    RAISE EXCEPTION 'Installments (%) must add up to the fee total (%).', v_sum, v_total USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_fee_installments_total
  AFTER INSERT OR UPDATE OR DELETE ON edu.fee_installments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION edu.check_fee_installment_total();

CREATE TABLE edu.student_fee_discounts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  student_id       UUID NOT NULL,
  fee_structure_id UUID,
  discount_type    edu.discount_type NOT NULL,
  amount_paise     edu.paise,
  percent_bps      INTEGER CHECK (percent_bps IS NULL OR percent_bps BETWEEN 1 AND 10000),
  reason           TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  created_by       UUID NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id),
  FOREIGN KEY (institute_id, created_by) REFERENCES edu.institute_members(institute_id, id),
  CONSTRAINT discount_value CHECK (
    (discount_type = 'FIXED' AND amount_paise > 0 AND percent_bps IS NULL)
    OR (discount_type = 'PERCENT' AND percent_bps IS NOT NULL AND amount_paise IS NULL)
  )
);

CREATE TABLE edu.invoices (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id     UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  invoice_number   TEXT NOT NULL,
  student_id       UUID NOT NULL,
  fee_structure_id UUID,
  installment_id   UUID,
  description      TEXT NOT NULL CHECK (char_length(description) BETWEEN 2 AND 200),
  due_date         DATE NOT NULL,
  gross_paise      edu.paise NOT NULL CHECK (gross_paise > 0),
  discount_paise   edu.paise NOT NULL DEFAULT 0,
  late_fee_paise   edu.paise NOT NULL DEFAULT 0,
  paid_paise       edu.paise NOT NULL DEFAULT 0,
  status           edu.invoice_status NOT NULL DEFAULT 'UNPAID',
  cancel_reason    TEXT CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  version          INTEGER NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, invoice_number),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  FOREIGN KEY (institute_id, fee_structure_id) REFERENCES edu.fee_structures(institute_id, id),
  FOREIGN KEY (institute_id, installment_id) REFERENCES edu.fee_installments(institute_id, id),
  CONSTRAINT invoices_discount_bound CHECK (discount_paise <= gross_paise),
  CONSTRAINT invoices_paid_bound CHECK (paid_paise <= gross_paise - discount_paise + late_fee_paise),
  CONSTRAINT invoices_status_consistent CHECK (
    CASE status
      WHEN 'CANCELLED' THEN paid_paise = 0
      WHEN 'PAID' THEN paid_paise = gross_paise - discount_paise + late_fee_paise
      WHEN 'UNPAID' THEN paid_paise = 0 AND gross_paise - discount_paise + late_fee_paise > 0
      ELSE paid_paise > 0 AND paid_paise < gross_paise - discount_paise + late_fee_paise
    END
  )
);
CREATE INDEX idx_invoices_student ON edu.invoices (institute_id, student_id, due_date);
CREATE INDEX idx_invoices_open ON edu.invoices (institute_id, due_date) WHERE status IN ('UNPAID', 'PARTIALLY_PAID');
CREATE UNIQUE INDEX idx_invoices_installment_once ON edu.invoices (institute_id, student_id, installment_id)
  WHERE installment_id IS NOT NULL AND status <> 'CANCELLED';

CREATE OR REPLACE FUNCTION edu.assign_invoice_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR btrim(NEW.invoice_number) = '' THEN
    NEW.invoice_number := 'INV-' || lpad(edu.next_institute_counter(NEW.institute_id, 'invoice')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_number
  BEFORE INSERT ON edu.invoices
  FOR EACH ROW EXECUTE FUNCTION edu.assign_invoice_number();

CREATE TABLE edu.payment_transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  invoice_id          UUID NOT NULL,
  student_id          UUID NOT NULL,
  amount_paise        edu.paise NOT NULL CHECK (amount_paise > 0),
  method              edu.fee_payment_method NOT NULL,
  reference           TEXT CHECK (reference IS NULL OR char_length(reference) <= 120),
  provider_payment_id TEXT UNIQUE,
  recorded_by         UUID,
  paid_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, invoice_id) REFERENCES edu.invoices(institute_id, id),
  FOREIGN KEY (institute_id, student_id) REFERENCES edu.students(institute_id, id),
  FOREIGN KEY (institute_id, recorded_by) REFERENCES edu.institute_members(institute_id, id)
);
CREATE INDEX idx_payment_transactions_invoice ON edu.payment_transactions (institute_id, invoice_id);
CREATE INDEX idx_payment_transactions_paid_at ON edu.payment_transactions (institute_id, paid_at DESC);

CREATE TABLE edu.fee_receipts (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  payment_transaction_id UUID NOT NULL,
  receipt_number         TEXT NOT NULL,
  issued_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, receipt_number),
  UNIQUE (institute_id, payment_transaction_id),
  FOREIGN KEY (institute_id, payment_transaction_id) REFERENCES edu.payment_transactions(institute_id, id)
);

CREATE OR REPLACE FUNCTION edu.assign_receipt_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.receipt_number IS NULL OR btrim(NEW.receipt_number) = '' THEN
    NEW.receipt_number := 'RCPT-' || lpad(edu.next_institute_counter(NEW.institute_id, 'receipt')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_fee_receipts_number
  BEFORE INSERT ON edu.fee_receipts
  FOR EACH ROW EXECUTE FUNCTION edu.assign_receipt_number();

CREATE TABLE edu.fee_refunds (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id           UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  payment_transaction_id UUID NOT NULL,
  amount_paise           edu.paise NOT NULL CHECK (amount_paise > 0),
  reason                 TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  refunded_by            UUID NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, payment_transaction_id) REFERENCES edu.payment_transactions(institute_id, id),
  FOREIGN KEY (institute_id, refunded_by) REFERENCES edu.institute_members(institute_id, id)
);

-- Ledger tables are insert-only.
CREATE TRIGGER trg_payment_transactions_immutable BEFORE UPDATE OR DELETE ON edu.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();
CREATE TRIGGER trg_fee_receipts_immutable BEFORE UPDATE OR DELETE ON edu.fee_receipts
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();
CREATE TRIGGER trg_fee_refunds_immutable BEFORE UPDATE OR DELETE ON edu.fee_refunds
  FOR EACH ROW EXECUTE FUNCTION edu.forbid_mutation();

SELECT edu.apply_tenant_rls(t) FROM unnest(ARRAY['fee_structures', 'fee_installments', 'invoices']) AS t;
SELECT edu.apply_tenant_rls(t, 'SELECT, INSERT')
  FROM unnest(ARRAY['student_fee_discounts', 'payment_transactions', 'fee_receipts', 'fee_refunds']) AS t;
