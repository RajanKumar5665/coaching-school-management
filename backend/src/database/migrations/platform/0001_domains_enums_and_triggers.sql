-- 0001_domains_enums_and_triggers.sql
-- Core domains, enum types, sequences, and immutability/audit triggers.

CREATE DOMAIN edu.paise AS BIGINT CHECK (VALUE >= 0);

CREATE TYPE edu.institute_type AS ENUM ('SCHOOL', 'COACHING');
CREATE TYPE edu.institute_status AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING');
CREATE TYPE edu.member_status AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED');
CREATE TYPE edu.role_scope AS ENUM ('PLATFORM', 'INSTITUTE');
CREATE TYPE edu.domain_type AS ENUM ('SUBDOMAIN', 'CUSTOM');
CREATE TYPE edu.domain_verification_status AS ENUM ('PENDING', 'VERIFIED', 'FAILED');
CREATE TYPE edu.ssl_status AS ENUM ('PENDING', 'ACTIVE', 'FAILED');
CREATE TYPE edu.domain_status AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE edu.subscription_status AS ENUM (
  'TRIAL',
  'ACTIVE',
  'GRACE_PERIOD',
  'SUSPENDED',
  'EXPIRED',
  'CANCELLED'
);
CREATE TYPE edu.payment_provider AS ENUM ('RAZORPAY', 'MANUAL');
CREATE TYPE edu.payment_status AS ENUM ('PENDING', 'CAPTURED', 'FAILED', 'REFUNDED');
CREATE TYPE edu.otp_purpose AS ENUM ('LOGIN', 'REGISTER', 'ACCOUNT_RECOVERY');
CREATE TYPE edu.actor_type AS ENUM ('operator_user', 'tenant_user');

CREATE SEQUENCE edu.institute_code_seq START WITH 1001 INCREMENT BY 1;
CREATE SEQUENCE edu.platform_invoice_seq START WITH 10001 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION edu.assign_institute_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    NEW.code := 'INST-' || lpad(nextval('edu.institute_code_seq')::text, 5, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION edu.assign_platform_invoice_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR btrim(NEW.invoice_number) = '' THEN
    NEW.invoice_number := 'PINV-' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYYMM') || '-' || lpad(nextval('edu.platform_invoice_seq')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION edu.forbid_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are insert-only and cannot be modified or deleted.', TG_TABLE_NAME
    USING ERRCODE = 'ED001';
END;
$$;

CREATE OR REPLACE FUNCTION edu.require_actor_context()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  actor_val TEXT;
BEGIN
  actor_val := NULLIF(btrim(current_setting('app.actor', true)), '');
  IF actor_val IS NULL THEN
    RAISE EXCEPTION 'Audited write on % requires app.actor context.', TG_TABLE_NAME
      USING ERRCODE = 'ED005';
  END IF;
  RETURN NEW;
END;
$$;
