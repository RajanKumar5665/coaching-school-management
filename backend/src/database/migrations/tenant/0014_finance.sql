-- tenant/0014_finance.sql  (main + every dedicated database)
-- Phase 6 (finance):
--   * edu.fee_categories: institute-wide heads such as Tuition, Transport or Exam. Structures, recurring fees and
--     invoices may carry one, so collections and dues can be read per head.
--   * edu.recurring_fees: a fee billed every month, quarter, half-year or year to the students of a class,
--     course or batch (or every active student of its branch). Each run bills a student at most once per fee and
--     period (partial unique index on invoices).
--   * Invoices remember the recurring fee and the billing period they came from; discounts may target a
--     recurring fee.

-- ---------------------------------------------------------------------------
-- Fee categories
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.fee_categories (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description  TEXT CHECK (description IS NULL OR char_length(description) <= 300),
  is_active    BOOLEAN NOT NULL DEFAULT true,
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_categories_name ON edu.fee_categories (institute_id, lower(name));
SELECT edu.apply_tenant_rls('fee_categories');
DROP TRIGGER IF EXISTS trg_fee_categories_updated_at ON edu.fee_categories;
CREATE TRIGGER trg_fee_categories_updated_at BEFORE UPDATE ON edu.fee_categories
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Recurring fees
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.recurring_fees (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id   UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  name           TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  category_id    UUID,
  standard_id    UUID,
  course_id      UUID,
  batch_id       UUID,
  amount_paise   edu.paise NOT NULL CHECK (amount_paise > 0),
  frequency      TEXT NOT NULL CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY')),
  due_day        INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 28),
  start_month    DATE NOT NULL CHECK (extract(day FROM start_month) = 1),
  end_month      DATE CHECK (end_month IS NULL OR extract(day FROM end_month) = 1),
  late_fee_paise edu.paise NOT NULL DEFAULT 0,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, category_id) REFERENCES edu.fee_categories(institute_id, id),
  FOREIGN KEY (institute_id, standard_id) REFERENCES edu.standards(institute_id, id),
  FOREIGN KEY (institute_id, course_id) REFERENCES edu.courses(institute_id, id),
  FOREIGN KEY (institute_id, batch_id) REFERENCES edu.batches(institute_id, id),
  CONSTRAINT recurring_fees_single_target CHECK (num_nonnulls(standard_id, course_id, batch_id) <= 1),
  CONSTRAINT recurring_fees_window CHECK (end_month IS NULL OR end_month >= start_month)
);
SELECT edu.apply_tenant_rls('recurring_fees');
SELECT edu.apply_branch_scope('recurring_fees',
  ARRAY['standards:standard_id', 'courses:course_id', 'batches:batch_id', 'anchor']);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_fees_branch_name
  ON edu.recurring_fees (institute_id, branch_id, lower(name));
DROP TRIGGER IF EXISTS trg_recurring_fees_updated_at ON edu.recurring_fees;
CREATE TRIGGER trg_recurring_fees_updated_at BEFORE UPDATE ON edu.recurring_fees
  FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Links on existing finance tables
-- ---------------------------------------------------------------------------
ALTER TABLE edu.fee_structures ADD COLUMN IF NOT EXISTS category_id UUID;
ALTER TABLE edu.invoices ADD COLUMN IF NOT EXISTS category_id UUID;
ALTER TABLE edu.invoices ADD COLUMN IF NOT EXISTS recurring_fee_id UUID;
ALTER TABLE edu.invoices ADD COLUMN IF NOT EXISTS billing_period DATE;
ALTER TABLE edu.student_fee_discounts ADD COLUMN IF NOT EXISTS recurring_fee_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_structures_category_fk') THEN
    ALTER TABLE edu.fee_structures ADD CONSTRAINT fee_structures_category_fk
      FOREIGN KEY (institute_id, category_id) REFERENCES edu.fee_categories(institute_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_category_fk') THEN
    ALTER TABLE edu.invoices ADD CONSTRAINT invoices_category_fk
      FOREIGN KEY (institute_id, category_id) REFERENCES edu.fee_categories(institute_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_recurring_fee_fk') THEN
    ALTER TABLE edu.invoices ADD CONSTRAINT invoices_recurring_fee_fk
      FOREIGN KEY (institute_id, recurring_fee_id) REFERENCES edu.recurring_fees(institute_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_recurring_period') THEN
    ALTER TABLE edu.invoices ADD CONSTRAINT invoices_recurring_period CHECK (
      (recurring_fee_id IS NULL AND billing_period IS NULL)
      OR (recurring_fee_id IS NOT NULL AND billing_period IS NOT NULL AND extract(day FROM billing_period) = 1
          AND fee_structure_id IS NULL AND installment_id IS NULL)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_fee_discounts_recurring_fk') THEN
    ALTER TABLE edu.student_fee_discounts ADD CONSTRAINT student_fee_discounts_recurring_fk
      FOREIGN KEY (institute_id, recurring_fee_id) REFERENCES edu.recurring_fees(institute_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_fee_discounts_single_target') THEN
    ALTER TABLE edu.student_fee_discounts ADD CONSTRAINT student_fee_discounts_single_target
      CHECK (fee_structure_id IS NULL OR recurring_fee_id IS NULL);
  END IF;
END $$;

-- A recurring fee bills a student at most once per period (a cancelled invoice frees the period).
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_recurring_once
  ON edu.invoices (institute_id, student_id, recurring_fee_id, billing_period)
  WHERE recurring_fee_id IS NOT NULL AND status <> 'CANCELLED';
CREATE INDEX IF NOT EXISTS idx_invoices_category ON edu.invoices (institute_id, category_id)
  WHERE category_id IS NOT NULL;
