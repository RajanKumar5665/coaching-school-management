-- platform/0015_provisioning_tenant_defaults.sql  (main database only)
-- Non-secret defaults (website template, public contact details) needed to (re)initialise a dedicated
-- tenant database on retry or reconciliation. Never holds credentials.
ALTER TABLE edu.provisioning_jobs ADD COLUMN tenant_defaults JSONB NOT NULL DEFAULT '{}'::jsonb;
