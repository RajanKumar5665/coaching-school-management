-- 0007_billing_orders_and_webhooks.sql
-- Razorpay subscription billing: provider orders, idempotent webhook ledger, and plan usage counters.

CREATE TYPE edu.billing_order_status AS ENUM ('CREATED', 'PAID', 'FAILED', 'CANCELLED');

CREATE TABLE edu.billing_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id        UUID NOT NULL,
  subscription_id     UUID NOT NULL,
  plan_id             UUID NOT NULL REFERENCES edu.subscription_plans(id),
  billing_months      INTEGER NOT NULL CHECK (billing_months BETWEEN 1 AND 36),
  amount_paise        edu.paise NOT NULL CHECK (amount_paise > 0),
  currency            TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  provider            edu.payment_provider NOT NULL DEFAULT 'RAZORPAY',
  provider_order_id   TEXT NOT NULL UNIQUE,
  status              edu.billing_order_status NOT NULL DEFAULT 'CREATED',
  platform_payment_id UUID REFERENCES edu.platform_payments(id),
  failure_reason      TEXT,
  created_by          TEXT NOT NULL,
  paid_at             TIMESTAMPTZ,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institute_id, id),
  FOREIGN KEY (institute_id, subscription_id) REFERENCES edu.subscriptions(institute_id, id) ON DELETE CASCADE,
  CONSTRAINT billing_orders_paid_consistent CHECK (
    (status = 'PAID') = (platform_payment_id IS NOT NULL AND paid_at IS NOT NULL)
  )
);

CREATE INDEX idx_billing_orders_institute ON edu.billing_orders (institute_id, created_at DESC);
CREATE INDEX idx_billing_orders_open ON edu.billing_orders (subscription_id) WHERE status = 'CREATED';

-- Provider webhook ledger: one row per provider event id makes processing idempotent.
CREATE TABLE edu.payment_webhook_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider          edu.payment_provider NOT NULL,
  provider_event_id TEXT NOT NULL CHECK (char_length(provider_event_id) BETWEEN 1 AND 128),
  event_type        TEXT NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 100),
  payload_sha256    TEXT NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  outcome           TEXT NOT NULL CHECK (char_length(outcome) BETWEEN 1 AND 100),
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);

CREATE TRIGGER trg_payment_webhook_events_immutable
  BEFORE UPDATE OR DELETE ON edu.payment_webhook_events
  FOR EACH ROW
  EXECUTE FUNCTION edu.forbid_mutation();

-- Grants: institutes create and read their own orders; settlement (payment + subscription extension) runs as edu_operator.
GRANT SELECT, INSERT, UPDATE ON edu.billing_orders TO edu_operator;
GRANT SELECT, INSERT ON edu.billing_orders TO edu_app;
GRANT SELECT, INSERT ON edu.payment_webhook_events TO edu_operator;

ALTER TABLE edu.billing_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.billing_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_orders_operator_all ON edu.billing_orders FOR ALL TO edu_operator USING (true) WITH CHECK (true);
CREATE POLICY billing_orders_app_select ON edu.billing_orders FOR SELECT TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
CREATE POLICY billing_orders_app_insert ON edu.billing_orders FOR INSERT TO edu_app
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid AND status = 'CREATED');

ALTER TABLE edu.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.payment_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_webhook_events_operator_all ON edu.payment_webhook_events FOR ALL TO edu_operator USING (true) WITH CHECK (true);
