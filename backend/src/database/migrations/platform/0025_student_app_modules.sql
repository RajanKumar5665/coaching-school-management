-- platform/0025_student_app_modules.sql  (main database only)
-- Phase 9: the student application.
--   * notifications: the notice board and the in-app notification list for students leave COMING_SOON and
--     are enabled by default (SMS, WhatsApp and email delivery come with the notification engine later).
--   * ai_questions: the AI question generator becomes available but stays DISABLED until an operator turns it
--     on for an institute, because every generation is a paid call to the AI provider.
-- Same FORCE RLS handling as platform/0023 and 0024.

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'ENABLED',
       description = 'Notice board and in-app notifications for students (SMS, WhatsApp and email later)'
 WHERE code = 'notifications';

UPDATE edu.module_catalog
   SET catalog_state = 'ENABLED', default_state = 'DISABLED',
       description = 'Questions drafted by AI from uploaded PDFs, for the question bank and student practice'
 WHERE code = 'ai_questions';

ALTER TABLE edu.institute_module_entitlements NO FORCE ROW LEVEL SECURITY;

UPDATE edu.institute_module_entitlements
   SET state = 'ENABLED', updated_at = now()
 WHERE module_code = 'notifications' AND state = 'COMING_SOON';

UPDATE edu.institute_module_entitlements
   SET state = 'DISABLED', updated_at = now()
 WHERE module_code = 'ai_questions' AND state = 'COMING_SOON';

ALTER TABLE edu.institute_module_entitlements FORCE ROW LEVEL SECURITY;
