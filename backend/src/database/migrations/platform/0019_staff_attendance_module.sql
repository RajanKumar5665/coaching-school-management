-- platform/0019_staff_attendance_module.sql  (main database only)
-- Phase 3A: the staff attendance module leaves COMING_SOON. It is enabled by default (it does nothing
-- until the owner saves the attendance location); operators can still disable it per institute.
-- FORCE RLS is lifted only inside this transaction so the owner can update existing entitlement rows
-- (see docs/database-migrations.md "Backfills on FORCE RLS tables"), then restored before commit.

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'ENABLED'
 WHERE code = 'staff_attendance';

ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

UPDATE edu.institute_module_entitlements
   SET state = 'ENABLED', updated_at = now()
 WHERE module_code = 'staff_attendance' AND state = 'COMING_SOON';

ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
