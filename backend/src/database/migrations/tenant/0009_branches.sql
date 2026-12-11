-- tenant/0009_branches.sql  (main + every dedicated database)
-- Phase 2 (ERP roadmap): an institute is now an organisation with one or more branches.
--   * edu.branches: one default branch per institute ("Main branch"), created for every existing institute.
--   * edu.member_branch_access: which branches a member may work in (members holding
--     institute:access_all_branches, e.g. owners, see every branch without rows here).
--   * branch_id on branch-owned tables. Anchor tables (standards, courses, students, teachers, ...) take the
--     branch of their parent when they have one, else the request's branch (app.branch_id), else the default
--     branch. Child tables (sections, invoices, payments, ...) always inherit their parent's branch.
--   * A RESTRICTIVE policy limits edu_app to the branches in app.branch_scope ('' or '*' = all), on top of
--     the existing institute policy. withTenantContext sets the scope from the authenticated member.
-- Existing rows all belong to the default branch. FORCE RLS is lifted only around owner backfills.

-- ---------------------------------------------------------------------------
-- Branches
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS edu.branches (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  code         TEXT NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name         TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  branch_type  edu.institute_type NOT NULL,
  status       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  is_default   BOOLEAN NOT NULL DEFAULT false,
  address      TEXT CHECK (address IS NULL OR char_length(address) <= 500),
  phone        TEXT CHECK (phone IS NULL OR phone ~ '^[0-9+][0-9 -]{6,19}$'),
  email        TEXT CHECK (email IS NULL OR char_length(email) <= 254),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  UNIQUE (institute_id, code),
  CONSTRAINT branches_default_active CHECK (NOT is_default OR status = 'ACTIVE')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_one_default ON edu.branches (institute_id) WHERE is_default;
CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_name ON edu.branches (institute_id, lower(name));

CREATE TABLE IF NOT EXISTS edu.member_branch_access (
  institute_id UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  member_id    UUID NOT NULL,
  branch_id    UUID NOT NULL,
  granted_by   TEXT NOT NULL CHECK (char_length(granted_by) BETWEEN 3 AND 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_id, member_id, branch_id),
  FOREIGN KEY (institute_id, member_id) REFERENCES edu.institute_members(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, branch_id) REFERENCES edu.branches(institute_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_member_branch_access_branch ON edu.member_branch_access (institute_id, branch_id);

-- Default branch and access for everything that already exists.
ALTER TABLE edu.institutes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institute_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.branches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.member_branch_access NO FORCE ROW LEVEL SECURITY;

INSERT INTO edu.branches (institute_id, code, name, branch_type, is_default, address, phone, email)
SELECT i.id, 'MAIN', 'Main branch', i.type, true, left(i.address, 500),
       CASE WHEN i.phone ~ '^[0-9+][0-9 -]{6,19}$' THEN i.phone END, left(i.email, 254)
  FROM edu.institutes i
 WHERE NOT EXISTS (SELECT 1 FROM edu.branches b WHERE b.institute_id = i.id AND b.is_default);

INSERT INTO edu.member_branch_access (institute_id, member_id, branch_id, granted_by)
SELECT m.institute_id, m.id, b.id, 'system:migration-0009'
  FROM edu.institute_members m
  JOIN edu.branches b ON b.institute_id = m.institute_id AND b.is_default
 WHERE m.deleted_at IS NULL
ON CONFLICT DO NOTHING;

ALTER TABLE edu.institute_members FORCE ROW LEVEL SECURITY;
ALTER TABLE edu.institutes FORCE ROW LEVEL SECURITY;

SELECT edu.apply_tenant_rls('branches');
SELECT edu.apply_tenant_rls('member_branch_access', 'SELECT, INSERT, DELETE');
-- The operator (vendor console, provisioning) creates and edits branches and initial access.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = 'branches' AND policyname = 'branches_operator_all') THEN
    CREATE POLICY branches_operator_all ON edu.branches FOR ALL TO edu_operator USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = 'member_branch_access' AND policyname = 'member_branch_access_operator_all') THEN
    CREATE POLICY member_branch_access_operator_all ON edu.member_branch_access FOR ALL TO edu_operator USING (true) WITH CHECK (true);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON edu.branches TO edu_operator;
GRANT SELECT, INSERT, DELETE ON edu.member_branch_access TO edu_operator;

DROP TRIGGER IF EXISTS trg_branches_updated_at ON edu.branches;
CREATE TRIGGER trg_branches_updated_at BEFORE UPDATE ON edu.branches FOR EACH ROW EXECUTE FUNCTION edu.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Branch scope
-- ---------------------------------------------------------------------------
-- '' (system jobs, operator) or '*' (all-branch members) = every branch; otherwise a comma-separated list.
CREATE OR REPLACE FUNCTION edu.branch_visible(p_branch UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $fn$
  SELECT COALESCE(current_setting('app.branch_scope', true), '') IN ('', '*')
      OR p_branch::text = ANY (string_to_array(current_setting('app.branch_scope', true), ','));
$fn$;
GRANT EXECUTE ON FUNCTION edu.branch_visible(UUID) TO edu_app, edu_operator;

-- BEFORE INSERT/UPDATE trigger. TG_ARGV: 'parent_table:fk_column' entries tried in order, optionally
-- followed by 'anchor' (the row may stand alone and then takes the request's or the default branch).
-- Parents are read with the scope lifted, so a row always gets its parent's real branch; the restrictive
-- policy's WITH CHECK then refuses it if that branch is outside the caller's scope.
CREATE OR REPLACE FUNCTION edu.assign_branch()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  spec TEXT;
  ref UUID;
  v_branch UUID;
  anchor BOOLEAN := false;
  changed BOOLEAN := false;
  saved TEXT;
  new_row JSONB := to_jsonb(NEW);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    FOREACH spec IN ARRAY TG_ARGV LOOP
      IF spec <> 'anchor' AND (new_row ->> split_part(spec, ':', 2)) IS DISTINCT FROM (to_jsonb(OLD) ->> split_part(spec, ':', 2)) THEN
        changed := true;
      END IF;
    END LOOP;
    IF NOT changed THEN
      NEW.branch_id := OLD.branch_id;
      RETURN NEW;
    END IF;
  END IF;

  saved := current_setting('app.branch_scope', true);
  PERFORM set_config('app.branch_scope', '', true);
  FOREACH spec IN ARRAY TG_ARGV LOOP
    IF spec = 'anchor' THEN
      anchor := true;
      CONTINUE;
    END IF;
    ref := (new_row ->> split_part(spec, ':', 2))::uuid;
    IF ref IS NOT NULL AND v_branch IS NULL THEN
      EXECUTE format('SELECT branch_id FROM edu.%I WHERE institute_id = $1 AND id = $2', split_part(spec, ':', 1))
        INTO v_branch USING NEW.institute_id, ref;
    END IF;
  END LOOP;
  PERFORM set_config('app.branch_scope', COALESCE(saved, ''), true);

  IF v_branch IS NOT NULL THEN
    NEW.branch_id := v_branch;
  ELSIF TG_OP = 'INSERT' AND NEW.branch_id IS NULL AND anchor THEN
    NEW.branch_id := COALESCE(
      NULLIF(current_setting('app.branch_id', true), '')::uuid,
      (SELECT b.id FROM edu.branches b WHERE b.institute_id = NEW.institute_id AND b.is_default)
    );
  ELSIF TG_OP = 'UPDATE' AND NEW.branch_id IS NULL THEN
    NEW.branch_id := OLD.branch_id;
  END IF;
  RETURN NEW;
END;
$fn$;

-- Adds branch_id (backfilled to the default branch), the FK, an index, the restrictive policy and the
-- assignment trigger. User triggers (insert-only guards, updated_at) are paused only for the backfill.
CREATE OR REPLACE FUNCTION edu.apply_branch_scope(tbl TEXT, parents TEXT[])
RETURNS VOID
LANGUAGE plpgsql
AS $fn$
BEGIN
  EXECUTE format('ALTER TABLE edu.%I ADD COLUMN IF NOT EXISTS branch_id UUID', tbl);
  ALTER TABLE edu.branches NO FORCE ROW LEVEL SECURITY;
  EXECUTE format('ALTER TABLE edu.%I NO FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE edu.%I DISABLE TRIGGER USER', tbl);
  EXECUTE format(
    'UPDATE edu.%I t SET branch_id = b.id FROM edu.branches b
      WHERE t.branch_id IS NULL AND b.institute_id = t.institute_id AND b.is_default', tbl);
  EXECUTE format('ALTER TABLE edu.%I ENABLE TRIGGER USER', tbl);
  EXECUTE format('ALTER TABLE edu.%I FORCE ROW LEVEL SECURITY', tbl);
  ALTER TABLE edu.branches FORCE ROW LEVEL SECURITY;
  EXECUTE format('ALTER TABLE edu.%I ALTER COLUMN branch_id SET NOT NULL', tbl);
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = tbl || '_branch_fk') THEN
    EXECUTE format(
      'ALTER TABLE edu.%I ADD CONSTRAINT %I FOREIGN KEY (institute_id, branch_id) REFERENCES edu.branches(institute_id, id)',
      tbl, tbl || '_branch_fk');
  END IF;
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON edu.%I (institute_id, branch_id)', 'idx_' || tbl || '_branch', tbl);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'edu' AND tablename = tbl AND policyname = tbl || '_branch_scope') THEN
    EXECUTE format(
      'CREATE POLICY %I ON edu.%I AS RESTRICTIVE FOR ALL TO edu_app
         USING (edu.branch_visible(branch_id)) WITH CHECK (edu.branch_visible(branch_id))',
      tbl || '_branch_scope', tbl);
  END IF;
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON edu.%I', 'trg_' || tbl || '_branch', tbl);
  EXECUTE format(
    'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON edu.%I FOR EACH ROW EXECUTE FUNCTION edu.assign_branch(%s)',
    'trg_' || tbl || '_branch', tbl,
    (SELECT string_agg(quote_literal(p), ', ') FROM unnest(parents) AS p));
END;
$fn$;

-- Order matters: parents first.
SELECT edu.apply_branch_scope('standards', ARRAY['anchor']);
SELECT edu.apply_branch_scope('courses', ARRAY['anchor']);
SELECT edu.apply_branch_scope('sections', ARRAY['standards:standard_id']);
SELECT edu.apply_branch_scope('batches', ARRAY['courses:course_id']);
SELECT edu.apply_branch_scope('subjects', ARRAY['standards:standard_id', 'courses:course_id', 'anchor']);
SELECT edu.apply_branch_scope('teachers', ARRAY['anchor']);
SELECT edu.apply_branch_scope('faculty_allocations', ARRAY['sections:section_id', 'batches:batch_id', 'teachers:teacher_id']);
SELECT edu.apply_branch_scope('teacher_leaves', ARRAY['teachers:teacher_id']);
SELECT edu.apply_branch_scope('teacher_salaries', ARRAY['teachers:teacher_id']);
SELECT edu.apply_branch_scope('students', ARRAY['standards:standard_id', 'courses:course_id', 'anchor']);
SELECT edu.apply_branch_scope('student_parents', ARRAY['students:student_id']);
SELECT edu.apply_branch_scope('student_documents', ARRAY['students:student_id']);
SELECT edu.apply_branch_scope('student_import_jobs', ARRAY['anchor']);
SELECT edu.apply_branch_scope('admission_requests', ARRAY['standards:standard_id', 'courses:course_id', 'anchor']);
SELECT edu.apply_branch_scope('student_attendance', ARRAY['students:student_id']);
SELECT edu.apply_branch_scope('student_attendance_corrections', ARRAY['student_attendance:attendance_id']);
SELECT edu.apply_branch_scope('fee_structures', ARRAY['standards:standard_id', 'courses:course_id', 'anchor']);
SELECT edu.apply_branch_scope('fee_installments', ARRAY['fee_structures:fee_structure_id']);
SELECT edu.apply_branch_scope('student_fee_discounts', ARRAY['students:student_id']);
SELECT edu.apply_branch_scope('invoices', ARRAY['students:student_id']);
SELECT edu.apply_branch_scope('payment_transactions', ARRAY['invoices:invoice_id', 'students:student_id']);
SELECT edu.apply_branch_scope('fee_receipts', ARRAY['payment_transactions:payment_transaction_id']);
SELECT edu.apply_branch_scope('fee_refunds', ARRAY['payment_transactions:payment_transaction_id']);
SELECT edu.apply_branch_scope('fee_payment_orders', ARRAY['invoices:invoice_id', 'students:student_id']);

-- Names are unique per branch now (two branches may both have "Class 6").
DROP INDEX IF EXISTS edu.idx_standards_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_standards_branch_name ON edu.standards (institute_id, branch_id, lower(name)) WHERE deleted_at IS NULL;
DROP INDEX IF EXISTS edu.idx_courses_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_branch_name ON edu.courses (institute_id, branch_id, lower(name)) WHERE deleted_at IS NULL;
DROP INDEX IF EXISTS edu.idx_subjects_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_branch_name ON edu.subjects
  (institute_id, branch_id, COALESCE(standard_id, course_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE deleted_at IS NULL;
DROP INDEX IF EXISTS edu.idx_fee_structures_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_structures_branch_name ON edu.fee_structures (institute_id, branch_id, lower(name));
