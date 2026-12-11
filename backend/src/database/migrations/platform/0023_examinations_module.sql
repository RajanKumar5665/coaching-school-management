-- platform/0023_examinations_module.sql  (main database only)
-- Phase 7: the examinations module (offline exams, marks entry, review, publication, marksheets and the
-- public result check) leaves COMING_SOON and is enabled by default; operators can still disable it per
-- institute. FORCE RLS is lifted only inside this transaction so the owner can update the existing
-- entitlement rows (see platform/0022), then restored before commit.

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'ENABLED',
       description = 'Exams, marks entry, results, marksheets and the public result check'
 WHERE code = 'examinations';

ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

UPDATE edu.institute_module_entitlements
   SET state = 'ENABLED', updated_at = now()
 WHERE module_code = 'examinations' AND state = 'COMING_SOON';

ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
