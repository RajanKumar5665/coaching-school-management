-- 0005_audit_statement_immutability.sql
-- Enforce statement-level immutability triggers on insert-only tables so even 0-row or TRUNCATE attempts fail with ED001.

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON edu.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON edu.audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION edu.forbid_mutation();

DROP TRIGGER IF EXISTS trg_platform_payments_immutable ON edu.platform_payments;
CREATE TRIGGER trg_platform_payments_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON edu.platform_payments
  FOR EACH STATEMENT
  EXECUTE FUNCTION edu.forbid_mutation();
