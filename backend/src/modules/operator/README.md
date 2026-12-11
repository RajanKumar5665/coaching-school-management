# Operator Module

## Purpose

Implements platform-wide Operator Console features: DB-aggregated overview metrics, support ticket management, platform announcements, global application settings, and audit log exploration.

## Dependencies

- `src/database/transaction.js` (`withOperatorTransaction`)
- `src/modules/audit/audit.service.js`
- `src/database/database-manager.js` (dedicated database pools, for dashboard counts)

## Vendor dashboard (`GET /api/v1/operator/dashboard`)

`operator-dashboard.service.js` returns everything the console's start page shows in one response:

- `metrics`: institutes, branches, students, staff, subscriptions by status, MRR and pending payment orders.
- `charts`: 12-month institute, branch and revenue series; institute status and type; subscriptions by status; module usage.
- `databases`: the shared count, each dedicated database's health and counts, and how many are unhealthy or still being checked.
- `tables`: institutes needing attention, owners awaiting activation, lapsed subscriptions, recent institutes, and recent operator changes (operator sign-ins are left out; they stay in the audit log).

How the data is gathered:

- Central figures come from the main database (`operator-dashboard.repository.js`).
- Branch and student counts come from each tenant store: one query for all SHARED institutes, one per active dedicated database.
- Dedicated databases are queried in the background:
  - At most 4 at a time, 5 seconds each.
  - The response waits at most 3 seconds.
  - Results are cached for 5 minutes (1 minute if the database did not answer).
  - A database not yet answered shows as "checking", and its counts are left out of the totals.
- Only counts leave the tenant stores, never row contents.
