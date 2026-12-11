-- platform/0022_planning_and_assignments_modules.sql  (main database only)
-- Phase 5: the timetable module (timetables, batch schedules and the academic calendar) and the assignments
-- module (homework and assignments) leave COMING_SOON. Both are enabled by default; operators can still
-- disable them per institute. FORCE RLS is lifted only inside this transaction so the owner can update the
-- existing entitlement rows (see platform/0019), then restored before commit.

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'ENABLED',
       description = CASE code
         WHEN 'timetable' THEN 'Timetables, batch schedules and the academic calendar'
         ELSE 'Homework and assignments with submissions, marks and feedback'
       END
 WHERE code IN ('timetable', 'assignments');

ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

UPDATE edu.institute_module_entitlements
   SET state = 'ENABLED', updated_at = now()
 WHERE module_code IN ('timetable', 'assignments') AND state = 'COMING_SOON';

ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
