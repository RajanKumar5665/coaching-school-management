# Fee Module

## Purpose

Fee structures with installments, student discounts, invoice generation, offline payments, receipts and refunds. All money is integer paise.

## Invariants

- Installments sum to the structure total (deferred constraint trigger).
- Invoice generation is idempotent (partial unique index per student and installment).
- Payments and refunds lock the invoice row first; DB CHECKs keep `paid_paise` within the net amount and the status consistent.
- `payment_transactions`, `fee_receipts`, `fee_refunds` are insert-only.
- `fee.helper.js` holds the pure paise math (BigInt for large products), unit-tested in `tests/fee-helper.test.js`.

## Online payments (Razorpay)

- `fee-online.*`: orders live in the institute's store (`edu.fee_payment_orders`); `edu.fee_order_routes` (main DB) maps a provider order to its institute so the platform webhook can route settlement.
- Settlement is shared by checkout verification and the webhook: lock order -> lock invoice -> insert `RAZORPAY` payment (unique `provider_payment_id`) -> invoice paid -> receipt -> order `PAID`. Replays return `ALREADY_PAID`; captures that would over-pay become `NEEDS_REVIEW`.

## Categories, recurring fees, ledger and dues (Phase 6)

- `edu.fee_categories` (institute-wide, unique names, deactivate instead of delete). Structures, recurring fees and invoices may carry one; an inactive category cannot be put on anything new. The summary adds `byCategory`.
- `fee-recurring.*` / `edu.recurring_fees`: amount per period, frequency (monthly, quarterly, half-yearly, yearly), due day 1-28, first and optional last month, late fee, and a target (class, course or batch, else every active student of the fee's branch; extra batch enrollments count). Target, frequency and first month never change; other edits apply to later periods only, and the last month cannot move before a billed period.
- Billing (`billRecurringPeriod`): one invoice per student, fee and period (`idx_invoices_recurring_once`, so repeats and races create nothing new). Students admitted after the period ends are skipped. Discounts: those aimed at the recurring fee, plus student-wide percentages; student-wide fixed amounts apply to structures only. Staff may bill up to next month; `npm run fees:daily` bills the current month for every institute, then applies late fees (the structure's or recurring fee's late fee, once per invoice).
- `fee-ledger.*`: the student statement (invoice, discount, late fee, payment, refund and cancellation entries with a running balance ending at the outstanding amount) and the dues report (open invoices per student, overdue first). Both are SQL aggregates under the institute and branch policies.
- An untargeted fee structure bills only the active students of its own branch.
- Tests: `tests/suites/finance.suite.js` (both database modes) and `tests/fee-period-helper.test.js`.

## Invoice and receipt documents

`GET /fees/invoices/:id` also returns `institute` (name, code, address, phone, email: the letterhead) and `payments` (each with its receipt number and `refundedPaise`, so paid = sum of payments less refunds). Receipts carry the institute's phone and email and the invoice's date and due date. The web app renders both with one printable layout (`frontend/web/src/fee-document.jsx`).
