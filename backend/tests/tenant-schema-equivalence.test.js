import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';

// Every table the tenant stream owns must be defined identically on the main database (created by
// the platform stream, roll-forward decision) and on a dedicated database (created by the tenant
// stream). Repository SQL is shared, so any drift here is a bug.
const TENANT_TABLES = [
  'database_identity',
  'users',
  'roles',
  'institutes',
  'institute_members',
  'institute_settings',
  'institute_attendance_settings',
  'website_configurations',
  // Phase 3 (tenant 0006)
  'institute_counters',
  'academic_sessions',
  'standards',
  'sections',
  'courses',
  'batches',
  'subjects',
  'teachers',
  'faculty_allocations',
  'teacher_leaves',
  'teacher_salaries',
  'students',
  'parents',
  'student_parents',
  'admission_requests',
  'student_attendance',
  'student_attendance_corrections',
  'fee_structures',
  'fee_installments',
  'student_fee_discounts',
  'invoices',
  'payment_transactions',
  'fee_receipts',
  'fee_refunds',
  'audit_logs',
  // Phase 3 completion (tenant 0007)
  'student_documents',
  'student_import_jobs',
  'fee_payment_orders',
  // Phase 3A staff attendance (tenant 0008)
  'staff_attendance_challenges',
  'staff_attendance',
  'attendance_correction_requests',
  'attendance_audit_logs',
  // Phase 2 branches (tenant 0009)
  'branches',
  'member_branch_access',
];
const TENANT_TYPES = [
  'institute_type',
  'institute_status',
  'member_status',
  'role_scope',
  'teacher_status',
  'request_status',
  'student_status',
  'gender',
  'admission_source',
  'student_attendance_status',
  'invoice_status',
  'fee_payment_method',
  'discount_type',
  'student_document_type',
  'import_job_status',
  'fee_order_status',
  'staff_attendance_status',
  'staff_verification_status',
  'staff_attendance_action',
];

const describeSchema = async (connectionString) => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const q = async (sql) => (await client.query(sql, [TENANT_TABLES])).rows;
    return {
      columns: await q(`
        SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'edu' AND table_name = ANY($1) ORDER BY 1, 2`),
      constraints: await q(`
        SELECT c.conrelid::regclass::text AS tbl, c.conname, pg_get_constraintdef(c.oid) AS def
        FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname = 'edu' AND r.relname = ANY($1) ORDER BY 1, 2`),
      indexes: await q(
        `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'edu' AND tablename = ANY($1) ORDER BY 1, 2`,
      ),
      rls: await q(`
        SELECT r.relname, r.relrowsecurity, r.relforcerowsecurity
        FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname = 'edu' AND r.relname = ANY($1) ORDER BY 1`),
      policies: await q(`
        SELECT tablename, policyname, cmd, roles::text, qual, with_check
        FROM pg_policies
        -- edu_router (central routing role, platform 0014) only ever reads the main database.
        WHERE schemaname = 'edu' AND tablename = ANY($1) AND NOT ('edu_router' = ANY(roles)) ORDER BY 1, 2`),
      triggers: await q(`
        SELECT r.relname, t.tgname, pg_get_triggerdef(t.oid) AS def
        FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE NOT t.tgisinternal AND n.nspname = 'edu' AND r.relname = ANY($1) ORDER BY 1, 2`),
      grants: await q(`
        SELECT table_name, grantee, privilege_type
        FROM information_schema.role_table_grants
        WHERE table_schema = 'edu' AND table_name = ANY($1) AND grantee IN ('edu_app', 'edu_operator') ORDER BY 1, 2, 3`),
      enums: (
        await client.query(
          `SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder)::text AS labels
           FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'edu' AND t.typname = ANY($1) GROUP BY 1 ORDER BY 1`,
          [TENANT_TYPES],
        )
      ).rows,
    };
  } finally {
    await client.end();
  }
};

describe('tenant schema equivalence (main vs dedicated)', () => {
  let main;
  let dedicated;

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL, target: 'main' });
    await runMigrations({ connectionString: env.DEDICATED_MIGRATION_DATABASE_URL, target: 'dedicated' });
    main = await describeSchema(env.MIGRATION_DATABASE_URL);
    dedicated = await describeSchema(env.DEDICATED_MIGRATION_DATABASE_URL);
  });

  for (const aspect of ['columns', 'constraints', 'indexes', 'rls', 'policies', 'triggers', 'grants', 'enums']) {
    it(`has identical ${aspect}`, () => {
      expect(dedicated[aspect].length).toBeGreaterThan(0);
      expect(dedicated[aspect]).toEqual(main[aspect]);
    });
  }
});
