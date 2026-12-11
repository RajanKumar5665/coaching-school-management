-- platform/0024_documents_module.sql  (main database only)
-- Phase 8: the documents module (certificates with approval, marksheet and certificate PDFs, numbering,
-- document history) leaves COMING_SOON and is enabled by default; operators can still disable it per
-- institute. Same FORCE RLS handling as platform/0023.

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'ENABLED',
       description = 'Certificates with approval, transfer certificates, marksheets, numbering and history'
 WHERE code = 'documents';

ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

UPDATE edu.institute_module_entitlements
   SET state = 'ENABLED', updated_at = now()
 WHERE module_code = 'documents' AND state = 'COMING_SOON';

ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
