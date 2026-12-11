-- tenant/0004_tenant_inspection_grants.sql  (main + every dedicated database)
-- Runtime schema checks (routing, verification, re-verification) run as edu_app inside a short
-- transaction; they need to read the tenant migration history. Read-only, no secrets in this table.
GRANT SELECT ON edu.tenant_schema_migrations TO edu_app, edu_operator;
