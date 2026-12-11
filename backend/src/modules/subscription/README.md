# Subscription Module

## Purpose

Manages SaaS subscription plans (prices stored in integer `edu.paise`), institute subscriptions, renewals, plan upgrades/downgrades, usage limit checks (`custom_domain_allowed`, student/teacher limits), and insert-only platform payments (`edu.platform_payments`).

## Dependencies

- `src/database/transaction.js` (`withOperatorTransaction`)
- `src/modules/audit/audit.service.js`

## Usage limits & lifecycle

- `checkPlanLimit(instituteId, metric, { adding })` — `STUDENTS`, `TEACHERS`, `CUSTOM_DOMAIN`; advisory-locked per institute + metric inside the caller's transaction.
- Entitlement is date-aware: a subscription past `grace_ends_at` is inactive even before the sweep runs.
- `runSubscriptionLifecycle()` — `npm run billing:lifecycle` or `POST /api/v1/operator/subscriptions/lifecycle/run`.
