-- platform/0018_fee_order_routes.sql  (main database only)
-- Phase 3 online fee payments: Razorpay webhooks arrive at the main API without a tenant. This central
-- map (provider order id -> institute) lets the webhook route the settlement to the institute's own
-- database. It holds no student or payment data; amounts and status live in edu.fee_payment_orders.

CREATE TABLE edu.fee_order_routes (
  provider_order_id TEXT PRIMARY KEY CHECK (provider_order_id ~ '^[A-Za-z0-9_]{6,100}$'),
  institute_id      UUID NOT NULL REFERENCES edu.institutes(id) ON DELETE CASCADE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_fee_order_routes_institute ON edu.fee_order_routes (institute_id);

GRANT SELECT, INSERT ON edu.fee_order_routes TO edu_app;
GRANT SELECT ON edu.fee_order_routes TO edu_operator;

ALTER TABLE edu.fee_order_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE edu.fee_order_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY fee_order_routes_operator_read ON edu.fee_order_routes
  FOR SELECT TO edu_operator USING (true);
CREATE POLICY fee_order_routes_app ON edu.fee_order_routes
  FOR ALL TO edu_app
  USING (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid)
  WITH CHECK (institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid);
