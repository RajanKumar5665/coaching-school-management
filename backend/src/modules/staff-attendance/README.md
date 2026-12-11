# Staff Attendance Module

## Purpose

Phase 3A: staff check in and out with a fresh GPS reading and a live selfie. Owners set the location and rules, review records and flags, view evidence, and decide correction requests.

## Files

- `staff-attendance.helper.js`: pure rules (Haversine distance, local time in the institute timezone, check-in window, late/half-day status, worked minutes, integrity flags), unit-tested in `tests/staff-attendance-helper.test.js`.
- `staff-attendance.repository.js`: SQL. Evidence columns (coordinates, photo keys, hashes) are hidden by the mapper unless `withEvidence`.
- `staff-attendance.service.js`: every rule, enforced on the server.
- `staff-attendance.validation.js`: Joi schemas.

## Invariants

- Server time only (`now()` of the transaction); the client's `capturedAt` only raises `CLIENT_CLOCK_SKEW`.
- Single-use challenges (120 s, hashed nonce, bound to the member and the action).
- One open record per member (partial unique index) plus a per-member advisory lock; one record per day unless multiple shifts are allowed.
- Distinct selfies: a member's photo hash can never be reused; check-out also differs from check-in (DB CHECK).
- The selfie is stored only after every check passes, and removed if the transaction does not commit.
- Staff never receive the workplace coordinates; evidence needs `institute:view_staff_attendance_evidence` and each view is audited.
- `attendance_audit_logs` is insert-only (`edu.forbid_mutation()` trigger, no UPDATE/DELETE grant).
- Retention: `npm run staff-attendance:retention` deletes photos and exact coordinates after `evidence_retention_days`.

## Client

The institute portal (`frontend/web`, "Check in") uses browser GPS (`watchPosition`, high accuracy) and the front camera via `getUserMedia`; there is no file picker. It needs HTTPS (or localhost). The API is client-neutral so the Phase 4 Expo app can reuse it.
