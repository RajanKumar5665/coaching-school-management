# Billing Module

## Purpose

Online subscription billing through Razorpay: creates provider orders, verifies checkout and webhook signatures, and settles each paid order exactly once into an insert-only platform payment plus a subscription extension.

## Tables

- `edu.billing_orders` — one row per provider order (`CREATED → PAID | FAILED | CANCELLED`, `FAILED → PAID` allowed). Institutes may insert/read their own rows (RLS); settlement runs as `edu_operator`.
- `edu.payment_webhook_events` — insert-only, unique per `(provider, provider_event_id)`.

## Dependencies

- `integrations/payment/razorpay.integration.js` (network + HMAC; test env never calls the network)
- `modules/subscription/subscription.service.js` (plans, subscription lock/extension, platform payment insert, usage)
- `modules/audit/audit.service.js`

## Invariants

- Provider calls never run inside a DB transaction.
- Lock order during settlement: billing order → subscription.
- Amounts must match the stored order to the paisa before settlement.
