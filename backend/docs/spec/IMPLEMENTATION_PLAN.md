# **Education SaaS Platform — Master Implementation Plan v2.0 (PERN · Hybrid Database Architecture)**

**Product Spec:** PRD.md & SRS.md v2.0\
  **Engineering Rules:** `AI/AI_RULES.md` & `AI/ARCHITECTURE.md` v2.2\
  **Workspace Root:** `c:\education saas`\
  **Local environment reported in original plan (not independently verified):** Node.js `v24.19.0`, npm `11.17.0`, PostgreSQL `18.6` (`edu_saas` dev & test DBs created: `education_saas_dev`, `education_saas_test`). `git`, `docker`, and `Redis` are not yet in `PATH`.

IMPORTANT

 **Architecture Precedence Alignment:** Per your `AI_RULES.md` and `ARCHITECTURE.md`, this plan replaces the PRD's generic Prisma mention with **`pg` (`node-postgres`) + hand-written checksummed SQL migrations**, uses **Joi** (with `stripUnknown: true`, `abortEarly: false`, `convert: true`) instead of Zod, uses **native ES Modules (`.js` extensions, `node:` built-ins)** only, replaces Models with **Repositories (`<module>.repository.js` extending `BaseRepository`)**, and enforces **3-layer PostgreSQL multi-tenancy (`institute_id` + composite foreign keys + `FORCE ROW LEVEL SECURITY` + restricted `edu_app` / `edu_operator` non-owner DB roles)**.

---

## **1. Repository & Monorepo Structure**

Use **npm workspaces** at `c:\education saas`:

```text

c:\education saas\\

├── package.json                      # npm workspaces root

├── .gitignore

├── .env.example

├── AI/

│   ├── AI_RULES.md                   # Engineering standards (source of truth)

│   └── ARCHITECTURE.md               # Layered PERN & multi-tenancy spec

├── backend/                          # Node.js ESM + Express + pg + Joi + JWT + BullMQ

│   ├── package.json                  # { "type": "module" }

│   ├── app.js                        # Express app only (middleware, headers, routes, error handler)

│   ├── server.js                     # Boot: env validation, assert-role, pool connect, listen, shutdown

│   ├── docs/

│   │   ├── api/                      # Mandatory \<module>.md endpoint handover contract

│   │   └── build-record.md           # Chronological build log

│   ├── public/                       # Static/public assets only (private evidence stays in S3)

│   ├── tests/                        # Integration tests running against real PostgreSQL as edu_app

│   └── src/

│       ├── config/                   # env.js (only file reading process.env), db, jwt, cors, rate-limit, upload

│       ├── database/

│       │   ├── pool.js               # Main pools + dedicated pool registry; bigint-safe parsers

│       │   ├── query.js              # Single SQL execution entry point + timing + SQLSTATE error translation

│       │   ├── sql.js                # Bound placeholder builder, dynamic WHERE, sortable whitelist, COUNT(\*) OVER () pagination

│       │   ├── transaction.js        # AsyncLocalStorage: withInstituteTransaction, withOperatorTransaction, withSystemTransaction

│       │   ├── mapper.js             # snake_case <-> camelCase + hidden fields (passwordHash, token digests, lockout counters)

│       │   ├── base-repository.js    # Generic institute-scoped CRUD, soft-delete (deleted_at), optimistic locking (version)

│       │   ├── assert-role.js        # Boot guard: refuses startup if DB user is superuser, BYPASSRLS, or table owner

│       │   ├── migrator.js           # Checksummed transactional SQL migration runner with advisory lock

│       │   ├── migrations/           # platform/ and tenant/ immutable checksummed SQL streams

│       │   └── seeds/                # Fictional seed data (roles, permissions, plans, test operator)

│       ├── shared/

│       │   ├── constants/            # Roles, permissions, statuses, SQLSTATE->error.code map, regexes

│       │   ├── errors/               # AppError + toAppError SQLSTATE mapper

│       │   ├── http/                 # Standard response ({ success, message, data, meta } / { success, message, error: { code } })

│       │   ├── logger/               # Structured logger with PII/secret redaction (zero console.log)

│       │   ├── middlewares/          # authenticate factory (aud check), authorize, tenant resolver, validate, rateLimit, headers, upload

│       │   ├── utils/                # Pure helpers (crypto tokens, Haversine distance, date, mask)

│       │   └── validators/           # Shared Joi fragments (uuid, mobileIN, email, pagination, lat/lng, paise)

│       ├── integrations/             # payment (Razorpay), sms (MSISDN normalization + DLT), email, push (FCM), whatsapp, storage (S3 private)

│       ├── api/

│       │   └── v1/

│       │       ├── routes/           # Split portals: operator/, institute/, student/, public/ + unified /api/v1/\* mounts

│       │       └── controllers/      # Thin controllers (<= 30 lines/fn, zero DB/Redis/3rd-party calls)

│       ├── modules/                  # Domain modules (\<module>.service/repository/validation/helper/constants/README.md)

│       ├── jobs/                     # BullMQ workers (notifications, retention purge, Excel import, session cleanup)

│       └── scripts/                  # migrate.js, create-migration.js, seed.js, reset-database.js

└── apps/

   ├── operator-web/                 # React + Vite (Operator / Super Admin Dashboard)

   ├── institute-web/                # React + Vite (Institute Owner & Teacher Dashboard)

   ├── website-engine/               # Next.js (Dynamic Multi-Tenant Institute Websites)

   └── student-mobile/               # React Native + Expo (Student App + optional Staff GPS Check-In/Out mode)

```

---

## **2. Non-Negotiable Engineering & Security Standards (Applied to Every Phase)**

### **2.1 Layered Request Lifecycle & Dependency Rules**

- **Flow:** `Route -> Middleware (Auth/Tenant/RateLimit) -> Joi Validation -> Controller -> Service -> Repository/Integration -> PostgreSQL -> Controller -> Standard Response`.
- **Import Direction:** `api -> modules -> shared -> config` and `modules -> integrations`.     
  - `shared` never imports from `modules`.
  - `config` never imports from `modules` or `shared`.
  - Cross-module reads **always** call the owning module's `.service.js`, never its `.repository.js` (only `auth` / `operator-auth` read user/operator repositories directly for password hashes).
  - No circular imports; every relative import ends in `.js`; built-ins use `node:`.

### **2.2 Multi-Portal Auth & Session Isolation**

Three authenticated portal groups plus public routes; operator, institute, student and optional parent audiences are distinct, never sharing sessions:

- `/api/v1/operator/*` (`aud: 'operator'`) — Operator / Super Admin (stored in `operator_users`, separate from tenant `users`).
- `/api/v1/institute/*` (and PRD module routes `/api/v1/institutes`, `/teachers`, `/students`, `/staff-attendance`, `/fees`, etc., `aud: 'institute'`) — Institute Owners & Teachers.
- `/api/v1/student/*` (`aud: 'student'` / `'parent'`) — Student Mobile App & Parent Portal.
- `/api/v1/public/*` (and `/api/v1/websites/resolve`, `/api/v1/admissions/enquiries`) — Public Institute Websites (no login, host-resolved `institute_id` inside `withInstituteTransaction`).

Auth & Token Invariants:

- Passwords hashed with `bcryptjs` (configured work factor); unknown-account logins still run a dummy hash compare (constant timing, no enumeration).
- Refresh tokens are `crypto.randomBytes`, stored only as **SHA-256 digests** in `user_sessions` (with `actor_type` CHECK constraint separating `operator_user` vs `user`), rotated on every refresh, and entire `token_family` revoked on replay.
- OTP challenges use **Claim Before You Compare** (`UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1 AND attempts < max_attempts AND expires_at > now() RETURNING code_hash`) in a single SQL statement.
- On auth routes, apply a coarse IP limiter before parsing/validation, then Joi validation before account-keyed limiting; normalize bucket keys and cap cardinality.

### **2.3 Three-Layer Multi-Tenancy (`institute_id`)**

1. **Structural Composite FKs:** Every institute-owned parent table exposes `UNIQUE (institute_id, id)` and child tables use `FOREIGN KEY (institute_id, parent_id) REFERENCES parent(institute_id, id)`. Cross-institute pointers cannot exist in the database.
2. **PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`):** Every institute-scoped table enforces `institute_id = NULLIF(current_setting('app.institute_id', true), '')::uuid`. With no tenant set, queries return 0 rows and inserts fail.
3. **Database Connection Roles & `AsyncLocalStorage` Transactions:**     
   - `edu_owner` runs migrations **only**; credentials never exist in API runtime env.
   - `edu_app` runs all institute/student/public requests via `withInstituteTransaction({ instituteId, actor }, fn)` using **`set_config(..., true)` (`SET LOCAL`)** on one pinned `pg` client.
   - `edu_operator` runs Operator Console cross-institute queries via `withOperatorTransaction(fn, { reason })` with grants restricted to platform/configuration tables (no access to raw private attendance selfies or sensitive student private payloads unless explicitly authorized).
   - `assert-role.js` blocks server startup if connected as superuser, `BYPASSRLS`, or table owner.

### **2.4 Data Integrity, Money & Validation Rules**

- **Money in Integer Paise:** Domain `edu.paise` (`bigint CHECK (VALUE >= 0)`) for all subscription prices, fees, invoices, discounts, refunds, and transactions; rupee conversion happens only at display edges.
- **Database-Assigned Numbers:** Student IDs, Invoice Numbers, Receipt Numbers, and Institute Codes are generated by PostgreSQL sequences/triggers/functions and read via `RETURNING` — never computed in JS.
- **Insert-Only Audit & Ledger Tables:** `payment_transactions`, `receipts` (or payment receipts), `audit_logs`, `attendance_audit_logs`, and `notification_logs` enforce insert-only via `BEFORE UPDATE OR DELETE` DB triggers (`SQLSTATE 'ED001'`).
- **Compare-and-Set State Transitions & Optimistic Locking:** Versioned tables carry `version` (`STALE_RESOURCE`); workflow state transitions use `WHERE ... AND status = $expected`.
- **Joi Validation Discipline:** `stripUnknown: true`, `abortEarly: false`, `convert: true`, `limit <= 100`, `express.json({ limit: '100kb' })`, `sortable` column allowlists, UUID checks on every ID, coordinate bounds (`lat` -90..90, `lng` -180..180), and `institute_id` never read from `req.body`.

### **2.5 Audit Register & Security Hardening (§22)**

- Full security headers on every response (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `X-XSS-Protection: 0` (legacy filter disabled; document divergence from inherited audit rule), `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cache-Control: no-store, no-cache, must-revalidate, private` on authenticated routes, no `X-Powered-By`).
- Uploads validated by **magic-byte sniffing** (not declared MIME), regenerated UUID object keys, private S3 storage with short-lived signed URLs, EXIF stripping where applicable, and CR/LF stripping on headers/filenames/logs.
- Password-reset/invite links built from configured `PUBLIC_BASE_URL` (never from `req.headers.host`).
- Automated tests must assert security headers, log redaction, SQLSTATE mapping, race conditions, and cross-tenant isolation (`edu_app`).

---

## **2.6 Binding hybrid database architecture — overrides single-pool assumptions**

### Database ownership and routing

- One main PostgreSQL database per environment contains `platform` (central operator/control plane) and `edu` (shared institute business data). Shared institutes use the configured main database, never a customer-supplied URL.
- Dedicated institutes use an independently created PostgreSQL database with the identical `edu` schema. The operator manually creates it and manually runs tenant migrations. The application never creates databases or runs DDL/migrations during registration, connection testing, boot or request routing.
- Central `platform.institutes` owns the institute UUID, slug, status, domains, routing, plans, modules, invitations, global identity directory, memberships, sessions, provisioning and audit. Central membership is authoritative for access; tenant-local user/profile records use the same UUIDs. No cross-database foreign keys. Central roles/permissions determine access; tenant-local references use composite institute keys. No copying private student data into platform tables for analytics.
- Tenant `edu.institutes` is the local identity anchor; every institute-owned table retains `institute_id`, composite foreign keys, parameterized filtering and FORCE RLS in both modes. Dedicated DBs also contain a migration-created singleton identity marker, claimed once by a restricted provisioning function; reject an already-bound or nonempty unassigned database. The main database has a distinct shared-mode marker and cannot be attached as dedicated.
- `platform.institute_database_configs`: institute_id (unique FK), mode SHARED/DEDICATED, encrypted_connection_string (NULL for shared), key_id, database_identity (unique for dedicated), credential_version, schema_version, status, last_verified_at, timestamps. Use database CHECK constraints for mode/secret consistency. Dedicated identity must be independently verified; registry uniqueness prevents duplicate attachment. Never expose secrets via ordinary reads, exports or audit.
- Runtime roles: `edu_operator` has narrow platform grants; `edu_app` has tenant DML only and no platform credentials access; a separate narrow routing/provisioning service role reads protected routing config and invokes approved initialization operations. No runtime role is a superuser, BYPASSRLS, migration owner or capable of assuming those roles. Main operator and shared pools can use separate role credentials against the same physical database. Dedicated runtime credentials must pass the same role and effective-grant checks. Verify at boot for main pools and before using any dedicated pool.

### Operator provisioning workflow

1. Operator authenticates with MFA and recent reauthentication for credential changes. Enter institute name, type, owner contact, slug, plan and enabled modules. Select SHARED or DEDICATED.
2. SHARED hides the credential field. DEDICATED requires a write-only PostgreSQL connection URL for an already migrated database. Never place it in URL params, frontend persistent storage, responses, logs, traces or job payloads.
3. Validate URL scheme/options, approved hosts/ports and network policy before connecting. Resolve and validate destinations against an operator-managed allowlist; block metadata endpoints, loopback and unauthorized private networks (explicitly approved local development endpoints permitted only in dev). Guard DNS rebinding through controlled egress/verified destinations. Require verified TLS in production, finite connection/query timeout and restricted runtime credentials. Never allow connection options to override security controls.
4. Verify migration checksums/version, required schema, constraints, RLS, runtime role and database identity. Reject incompatible, already assigned or unprepared DBs; do not repair/migrate from the console. Persist an authenticated-encrypted credential using external key management (e.g. KMS); keep keys separate from DB and support key rotation. Verification results expose sanitized status only.
5. Reserve institute UUID, unique slug, configuration, plan, module entitlements and provisioning job in main DB transaction with status PROVISIONING; use idempotency key and unique constraints. No invitation sent yet.
6. Initialize local identity, membership/profile, institute settings, attendance settings, website configuration and tenant defaults in a pinned transaction on selected DB. Dedicated identity claim and initialization are atomic; use idempotent initialization keyed by UUID. Shared mode may combine platform and tenant writes only if one appropriately restricted connection and transaction are explicitly designed for it; otherwise use the same staged workflow.
7. Confirm local initialization and ownership, finalize central membership and mark ACTIVE in main transaction; insert outbox invitation event in that transaction. Worker sends single-use owner activation invitation; no plaintext passwords.
8. On failure leave PROVISIONING_FAILED, retry safely from recorded steps, and keep routing disabled. A reconciliation job detects a successful tenant commit followed by failed central update and resumes safely. No distributed transaction claim; no destructive automatic rollback of customer databases.

### Request execution

- Resolve verified hostname from the trusted ingress/domain registry, or mobile institute selection validated against signed token and central active membership. A public website request uses only the resolved active institute and explicitly public projections. Never trust institute_id in body or an unverified forwarded host. API on a central hostname must verify the selected tenant against membership; Origin is not authentication.
- Verify JWT issuer, audience, expiration and signature; enforce current session, membership, institute status, permissions, subscription and module entitlement. Public endpoints enforce public access policy instead of requiring a user. Central authentication uses identity directory, not a scan over customer databases. No tenant pool chosen from a client URL.
- `database-manager.js` selects shared pool or a dedicated pool keyed by institute UUID + credential version. Deduplicate concurrent pool creation; bound pool count, connections and idle lifetime; drain retired pools after credential rotation; invalidate cached routing on suspension/rotation. Apply statement and transaction timeouts. An unavailable/invalid dedicated DB returns sanitized 503 `TENANT_DATABASE_UNAVAILABLE` or `TENANT_SCHEMA_INCOMPATIBLE`; never route to shared fallback.
- Services own transactions: `withInstituteTransaction({ instituteId, actor }, fn)` obtains selected pool client, BEGIN, sets transaction-local institute/actor via bound `set_config`, invokes repository using pinned client, COMMIT/ROLLBACK, releases in finally. Missing context fails closed; nested work joins only matching transaction or explicit savepoint, never silently switches pools. Operator transactions remain central; cross-database workflows use outbox/idempotent staged operations. Workers use explicit verified institute context and same routing, not a global shared pool.
- Repository SQL identical for shared/dedicated. No per-customer controllers or migrations. Every read/write has institute scope; RLS includes USING and WITH CHECK; no context yields no rows and rejects writes. Private staff evidence and payment details remain tenant-scoped. Operator analytics use authorized aggregates, not unrestricted cross-tenant queries.

### Migration and deployment rules

```text
backend/src/database/
  migrations/
    platform/     # main DB only
    tenant/       # main DB + every dedicated DB
  database-manager.js
  schema-validator.js
  pool.js
  transaction.js
  migrator.js
```

- Separate migration history and checksum namespaces. Apply both streams to main DB, tenant stream only to dedicated DBs. Dedicated databases are migrated manually using an explicit target selected through a secure CLI environment, separate owner credentials, backup and migration lock. No production secrets on command line or in source. Applied migrations immutable; roll forward only.
- Track required/compatible schema versions centrally. Deploy backward-compatible changes in stages; verify all relevant targets before enabling modules or incompatible code. Block incompatible tenants rather than issuing queries against missing tables. New dedicated attach requires the supported migration version and validated role/identity.
- Credential rotation: verify candidate against the same bound DB identity, atomically update encrypted config/version, invalidate caches and drain old pools. Failed verification leaves current config unchanged. No implicit database reassignment. Moving existing shared data to dedicated is a separate approved maintenance workflow (backup, quiesce writes, copy scoped data, validate counts/constraints/identity, controlled cutover and rollback); disabled in initial release.
- Back up main and each dedicated database separately; test restore with routing disabled until identity and consistency are verified. Define RPO/RTO with customers before launch.

### Operator API and UI contract

| Method | Endpoint (under /api/v1/operator) | Purpose |
|---|---|---|
| POST | /database-connections/verify | Validate prepared dedicated URL; return short-lived opaque verification reference and sanitized status |
| POST | /institutes | Create institute with mode, plan, modules and optional one-time verification reference |
| GET | /institutes/:id/database | Return mode, health, schema version and last verified time only |
| POST | /institutes/:id/provisioning/retry | Resume failed provisioning idempotently |
| POST | /institutes/:id/database/rotate | Verify and rotate dedicated credentials, same DB identity only |
| POST | /institutes/:id/database/reverify | Recheck configuration and schema without migration |

Verification reference is operator-bound, expiring, single-use, with encrypted temporary credential storage and cleanup. Do not expose unrestricted connection test endpoints. All writes audited without secrets; require MFA/reauth, strict rate limits and permissions. UI displays mode, health, migration version and provisioning progress, never the saved URL. SHARED rejects dedicated credential fields; DEDICATED requires valid verification. Module state ENABLED/DISABLED/COMING_SOON is enforced server-side alongside plan and permissions; unavailable modules cannot be called directly.

### Required acceptance tests (real PostgreSQL)

- Two shared institutes cannot read/write each other's rows; shared vs dedicated and two dedicated institutes never cross-route. Host/token mismatch rejected; missing/empty RLS context fails closed; connection reuse does not leak context; composite FK rejects cross-institute link.
- Dedicated URL missing, wrong schema/checksum, privileged role, invalid TLS, disallowed destination, duplicate identity, wrong bound institute, or shared DB target: reject before activation. No DDL executed by runtime; no fallback when dedicated DB offline.
- Parallel provisioning and duplicate requests create one institute/identity; failed initialization cannot activate; crash after tenant commit reconciles correctly; invitation delivered only after activation. Verify rotation during concurrent traffic and pool limits/eviction.
- Test each tenant module, public domain, job, webhook, upload and report in both modes. Verify central session revocation and module/plan restrictions. Assert secret redaction in logs, errors, audits, API and queues. Test migration compatibility and restore for main and dedicated DBs.

---

## **3. Phased Implementation Roadmap**

Each phase produces working migrations, modules (with `README.md`), `docs/api/<module>.md`, and automated tests on main and dedicated test databases with restricted runtime roles. Section 2.6 is mandatory from Phase 0; complete routing, verification, provisioning recovery and both-mode isolation tests before Phase 2 exits. **One phase must pass all checks before starting the next.**

### **Phase 0: Environment Prerequisites & Monorepo Foundation**

- **Local Prerequisites:**     
  - Create restricted PostgreSQL roles and schemas (`platform`, `edu`) in main dev/test databases; provision separate dedicated test databases using tenant migrations only. Migration credentials are never provided to the API runtime.
  - Install/configure **Git** and **Redis** (local Windows/Memurai or cloud Redis URL) for BullMQ & rate limiting.
  - Set up workspace `package.json` (npm workspaces), `.gitignore`, `.env.example`, ESLint + Prettier config, and `AI/` rule docs.
- **Database Core (`backend/src/database/`):**     
  - `pool.js` (with `int8` preserved as strings or explicitly converted to BigInt; safe-integer checks at API boundaries, `DATE` -> `'YYYY-MM-DD'`, `NUMERIC` -> string), `query.js`, `sql.js`, `transaction.js` (`AsyncLocalStorage` + `SET LOCAL`), `mapper.js`, `base-repository.js`, `assert-role.js`, `migrator.js`.
- **Shared Core (`backend/src/shared/` & `backend/src/config/`):**     
  - `config/env.js` (Joi-validated boot env), `AppError` + SQLSTATE->`error.code` mapper, standard HTTP response helpers (`sendSuccess`, `sendPaginated`), redacted logger, Helmet/header middleware, error handler.
- **Exit Gate:** `assert-role.js` rejects superuser and passes as `edu_app`; `migrator.js` applies both migration streams to main test DB and tenant stream to dedicated test DB using separate migration credentials; `/api/v1/health` passes security header & log redaction tests.

---

### **Phase 1: Foundation — Auth, Sessions, RBAC & Multi-Tenancy**

- **SQL Migrations (`0002`–`0004`):**     
  - Platform: `operator_users`, central identity directory, institute memberships, OTP challenges, sessions (actor type, audience, token family); tenant: local `users` and institute membership/profile records linked by stable UUIDs. Authentication and revocation remain central; private education data stays in the routed database.
  - `roles`, `permissions`, `role_permissions`.
  - Platform: `institutes`, `institute_domains`, `institute_database_configs`, `institute_members`, `provisioning_jobs`, module catalogue and entitlements. Tenant: `edu.institutes` local identity, `edu.institute_members` and tenant-scoped tables with composite keys and FORCE RLS.
  - `subscription_plans`, `subscriptions`, `platform_payments`, `institute_settings`, `audit_logs` (monthly partitioned + insert-only trigger).
- **Modules:**     
  - `operator-auth` (`/api/v1/operator/auth/*`) — Operator login, refresh rotation, logout, sessions.
  - `auth` (`/api/v1/auth/*`) — Institute & Student login (email/password, mobile+OTP with claim-before-compare, Google OAuth), refresh rotation + replay detection, device sessions, account recovery.
  - `user` & `role` — User identity profile + `institute_members` RBAC resolution.
  - `audit` — `recordAudit()` helper inside transactions + query endpoints.
- **Middleware:** `authenticate(audience)`, `resolveInstituteContext`, `requirePermission(...)`, `enforceInstituteActive`.
- **Seeds (`src/database/seeds/`):** Fictional seed data for roles (`OPERATOR`, `INSTITUTE_OWNER`, `TEACHER`, `STUDENT`, `PARENT`), granular permission matrix, Starter (`49900` paise / 100 students), Growth (`99900` paise / 500 students), Professional (`249900` paise / 2000 students), and fictional test Operator.
- **Exit Gate:** Integration tests pass for JWT audience isolation, refresh token replay family revocation, OTP race/lockout, dummy-hash behavior and enumeration resistance, and RLS isolation (`edu_app`).

---

### **Phase 2: Operator Dashboard & Platform Management**

- **Backend Modules:**     
  - `operator` (`/api/v1/operator/*`) — Platform analytics (`COUNT` in DB, never over pages), support requests, platform-wide announcements, global settings, audit log explorer (via `withOperatorTransaction`).
  - `institute` (`/api/v1/operator/institutes/*` & `/api/v1/institutes/*`) — Provision institute using the mandatory hybrid provisioning workflow in section 2.6. Reserve code, slug, subscription and owner invitation centrally; initialize local institute identity, owner membership, settings, attendance settings, website configuration and QR version in the selected tenant database. Activate only after both stores are verified. Publish invitation via transactional outbox after activation. Never claim a single atomic transaction across separate databases.
  - `domain` (`/api/v1/operator/domains/*`) — Subdomains (`<slug>.platform.com`), custom domains, TXT/CNAME verification workflow, SSL status, domain activation/suspension.
  - `subscription` (`/api/v1/operator/subscriptions/*`, `/api/v1/operator/plans/*`) — Plan CRUD, assign/upgrade/downgrade, trial & grace periods, invoice generation, Razorpay billing/webhooks, usage limit enforcement service (`checkPlanLimit(instituteId, metric)`).
- **Frontend (`apps/operator-web` — React + Vite):**     
  - Responsive layout (desktop/tablet/mobile): Sign-in, Platform KPIs, Institutes table + Create Institute wizard (SHARED/DEDICATED selection, write-only connection URL, verification status, retry and rotation), Domain & DNS verification view, Subscription Plans & Billing/Invoices, Support Queue, Announcements, Audit Logs.
- **Docs & Exit Gate:** `docs/api/operator.md`, `institute.md`, `domain.md`, `subscription.md` written. Tests verify shared and dedicated provisioning, partial failure recovery, idempotency, suspended institute blocking, and subscription plan limit enforcement.

---

### **Phase 3: Institute Core Operations (Students, Teachers, Academics & Fees)**

- **SQL Migrations:**     
  - `academic_sessions`, `courses`, `standards`, `sections`, `batches`, `subjects`, `faculty_allocations` (all with `institute_id` + composite FKs + `FORCE RLS`).
  - `teachers`, `teacher_leaves`, `teacher_salaries`.
  - `students` (DB-assigned student code via sequence/trigger), `parents`, `student_parents`, `admission_requests`, `student_documents`.
  - `student_attendance` (kept strictly separate from staff attendance), `student_attendance_corrections`.
  - `fee_structures`, `student_fee_discounts`, `invoices`, `payment_transactions` (insert-only trigger), `fee_receipts` (insert-only, DB-assigned receipt number), `fee_refunds`.
- **Backend Modules:**     
  - `teacher` (`/api/v1/teachers`) — Create teacher, assign subjects/classes/batches, custom permission overrides (cannot create other teachers or alter ownership), leave & salary records.
  - `academic` (`/api/v1/classes`, `/api/v1/batches`, `/api/v1/courses`, `/api/v1/subjects`) — School (Sessions/Standards/Sections/Terms) & Coaching (Courses/Batches/Timings) modes.
  - `student` (`/api/v1/students`) — Admission, profile, S3 private photo/docs, search/pagination (`COUNT(*) OVER ()`), bulk Excel import (`BullMQ`), PDF ID card generation, transfer/withdrawal.
  - `attendance` (`/api/v1/attendance`) — Daily/class/batch/bulk student attendance (`PRESENT`/`ABSENT`/`LATE`), history, monthly DB-aggregated reports, correction requests.
  - `fee` & `payment` (`/api/v1/fees`, `/api/v1/payments`) — Fee structures, installments, discounts/scholarships, late fees, Razorpay order + webhook signature verification, offline payment, refunds, receipts — using DB transactions, `edu.paise`, and lock ordering.
  - `admission` (`/api/v1/admissions`) — Approve/reject requests atomically.
- **Frontend (`apps/institute-web` — React + Vite):**     
  - Role-adaptive dashboard (block-level permission filtering per `AI_RULES.md` §7 so unauthorized financial metrics are omitted, never sent as `0`): Overview, Students (+ bulk import & ID cards), Teachers & Permissions, Classes/Batches/Subjects, Student Attendance, Fees/Invoices/Payments/Receipts, Admissions Inbox, Institute Settings & QR download.
- **Exit Gate:** Cross-institute isolation tests for every Phase 3 repository in both database modes, concurrent payment/invoice race test, student plan-limit enforcement test, and end-to-end Institute Owner & Teacher workflow verification.

---

### **Phase 3A: Staff GPS Attendance & Live Selfie Verification**

- **SQL Migrations:**     
  - `institute_attendance_settings` (saved `latitude`, `longitude`, `allowed_radius_meters`, `max_gps_accuracy_meters`, working hours, check-in window, `late_threshold_minutes`, `half_day_threshold_minutes`, `allow_multiple_shifts`, `break_duration_minutes`, `evidence_retention_days`, privacy notice version).
  - `staff_attendance` (`institute_id`, `member_id`, `attendance_date`, `shift_number`, server-recorded `check_in_at` / `check_out_at`, check-in/out `lat`, `lng`, `accuracy_m`, `distance_m`, `photo_key`, `photo_sha256`, `integrity_flags`, `worked_minutes`, `status` [`PRESENT`, `LATE`, `HALF_DAY`, `ABSENT`], `verification_status`, partial unique index enforcing 1 open/daily record unless multi-shift).
  - `attendance_correction_requests` & `attendance_audit_logs` (insert-only trigger).
- **Backend Module (`staff-attendance`):**     
  - `/api/v1/institutes/attendance-settings` — Owner-only update with lat/lng bounds (`-90..90`, `-180..180`), radius & rule validation, audit-logged.
  - `/api/v1/staff-attendance/check-in` — Multipart upload (magic-byte sniffed JPEG/PNG/WebP + regenerated UUID S3 key in private bucket) + fresh GPS payload; rejects if open session exists, location outside Haversine radius, or `accuracy_m > max_gps_accuracy_meters`; records server timestamp & mock-location/integrity flags without trusting client signals blindly.
  - `/api/v1/staff-attendance/check-out` — Requires active check-in; requires **new** GPS coordinates + **separate** live selfie (rejects duplicate `photo_sha256`); independently verifies geofence & accuracy; computes `worked_minutes` and break deductions on server.
  - `/api/v1/staff-attendance/my-attendance`, `/history`, `/reports`, `/correction-requests` — Staff self-history, correction submission, Owner/Admin approval/rejection with mandatory reason + audit log, daily/weekly/monthly/missing-checkout DB reports, short-lived S3 signed URLs gated by `INSTITUTE_VIEW_STAFF_ATTENDANCE_EVIDENCE` + tenant check.
  - `BullMQ` retention cleanup job purging expired S3 evidence & GPS coordinates per `evidence_retention_days`.
- **Exit Gate:** Automated tests covering outside-geofence rejection, poor GPS accuracy rejection, duplicate check-in rejection, check-out without check-in, identical selfie hash rejection, server working-duration & late/half-day calculation, signed URL permission denial, correction audit immutability, and race-condition check on concurrent check-in requests.

---

### **Phase 4: Student Mobile Application & QR Joining**

- **Backend Enhancements:**     
  - `qr-invite` & `admission` endpoints: signed, expiring, revocable QR tokens (`QR_SIGNING_SECRET`), rate-limited validation, deep-link recovery token, student profile + admission submission.
- **Mobile App (`apps/student-mobile` — React Native + Expo):**     
  - Mobile + OTP auth & Google Sign-In with `expo-secure-store` & refresh-token rotation.
  - Universal Links / Android App Links + store fallback + deferred deep link / QR rescan recovery.
  - Bottom tabs: **Home**, **Classes**, **Attendance**, **Exams**, **Profile**.
  - Secondary screens: **Fees**, **Payment History**, **Receipts (PDF/signed URL)**, **Assignments**, **Study Materials**, **Timetable**, **Announcements**, **Notifications**, **Support**.
  - *(Staff GPS Mode if unified in Expo app)*: Dedicated foreground-only `expo-location` + front-camera-only `expo-camera` (gallery disabled) Check-In / Check-Out screen with privacy notice.
- **Exit Gate:** End-to-end verification on Expo emulator/device: QR join -> OTP/Google auth -> admission request -> Owner approval -> live Student Dashboard & fee receipt download.

---

### **Phase 5: Dynamic Institute Website Engine (Next.js)**

- **Backend Module (`website`):**     
  - `/api/v1/websites/resolve` (host-resolved public config inside `withInstituteTransaction` — zero cross-tenant leakage), `/api/v1/websites/config` (Owner editor), `/api/v1/public/enquiries` (rate-limited admission enquiry submission).
- **Frontend (`apps/website-engine` — Next.js):**     
  - Single multi-tenant Next.js deployment resolving `Host` (subdomain or verified custom domain) via backend API + short Redis/ISR cache.
  - Multiple reusable templates (e.g., *Classic School*, *Modern Coaching*, *Minimal Academy*) sharing dynamic data components.
  - Public Pages: **Home**, **About**, **Courses**, **Faculty**, **Admissions**, **Gallery**, **Notices**, **Contact**.
  - `apps/institute-web` Website CMS editor for template, theme, banners, courses, faculty, gallery, notices, social links, and enquiry toggle.
- **Exit Gate:** Two institutes on distinct subdomains/domains render distinct templates & content from the same Next.js app; enquiry submits strictly to the resolved institute.

---

### **Phase 6: Academic Modules & Parent Portal**

- **SQL Migrations & Backend Modules:**     
  - `examination` (`/api/v1/examinations`) — Exam scheduling, question bank (MCQ, multi-answer, short-answer, descriptive), negative marking (integer/scaled scoring), timed `examination_attempts` (server-enforced deadline), auto-grading + manual grading, publish results, DB-computed rank lists, report downloads.
  - `assignment` (`/api/v1/assignments`) — Class/batch assignments, deadlines, S3 attachments, student submissions, teacher evaluation & feedback.
  - `material` (`/api/v1/materials`) — PDF/image/doc/video materials, subject/class scoping, download permissions, scheduled publication date.
  - `timetable` (`/api/v1/timetables`) — Class/batch/teacher schedules, conflict detection, extra classes, cancellations, holiday calendar.
  - `parent` (`/api/v1/parents`) — Parent linking to 1+ students, read-only attendance, fees/receipts, exam results, assignments, announcements, and authorized teacher communication.
- **Frontend Updates:** Institute Web teacher/owner workflows + Student Mobile & Parent screens.
- **Exit Gate:** Exam attempt concurrency/timer test, negative marking accuracy test, assignment submission & grading flow, parent multi-child isolation test.

---

### **Phase 7: Notification Engine**

- **Backend Module (`notification`) & Integrations (`sms`, `email`, `push`, `whatsapp`):**     
  - `notifications`, `notification_logs` (insert-only), `notification_preferences`, `institute_notification_settings`.
  - BullMQ queue + workers with idempotency keys (duplicate prevention), exponential backoff retries, delivery status tracking.
  - Strict integration driver rules (`AI_RULES.md` §2): SMS driver owns MSISDN normalization (`toMsisdn()`) and DLT-approved template enforcement (never queue unapproved DLT SMS templates).
  - Event hooks for the following notification events (student absent, fee due, payment successful, new assignment, exam scheduled, result published, new study material, class cancelled, admission approved/rejected, announcement, teacher leave approval).
- **Exit Gate:** Idempotent queuing test, retry & dead-letter handling test, preference opt-out test, and FCM + Email + SMS sandbox verification.

---

### **Phase 8: Production Hardening, Testing & Launch Readiness**

- **Security & Compliance Verification:**     
  - Full cross-tenant test suite (asserting every module passes tenant isolation when run as `edu_app`).
  - Header & log-redaction test suite, SQLSTATE error mapping verification, `npm audit` against vulnerability register, secret scan.
  - Load tests on auth, attendance, website resolution, and exam submission.
- **Operations & Deployment:**     
  - PostgreSQL backup (`pg_dump` / WAL) + tested restore drill.
  - Nginx reverse proxy (wildcard subdomains + custom domain SSL automation), separate staging & production environments, Sentry error tracking.
- **Exit Gate:** All applicable PRD production acceptance criteria and the additional hybrid database acceptance criteria in this plan verified and documented in `docs/build-record.md`.

---

## **4. Open Decisions Before Writing Phase 0 Code**

1. **Staff GPS Check-In/Out Client Surface:** Confirm whether staff GPS + live selfie attendance should live as a **role-aware mode inside the React Native Expo app** (recommended for native camera-only capture & device integrity signals), in **`apps/institute-web` (mobile web)**, or both.
2. **Local Redis & Git Setup:** Confirm whether to install **Git** and **Redis/Memurai** locally on Windows now, or use a hosted Redis instance during development.
3. **Notification & Storage Sandboxes:** Confirm preferred dev/staging providers for **Email** (SMTP/SES/Resend), **SMS** (MSG91/SMSCountry with DLT templates), and **S3-compatible storage** (AWS S3 vs local MinIO).

## 5. AI implementation contract and release gate

Read this plan, the Education PRD/SRS and actual repository AI/AI_RULES.md and AI/ARCHITECTURE.md before edits. This plan supersedes prior single-pool database assumptions; reconcile conflicting architecture docs explicitly. Keep the original Education product scope, not GymOS or temple-specific features. No TypeScript, ORM, Zod, CommonJS or automatic tenant migrations without owner approval. Keep existing folder and layer conventions. Every controller is thin, every service owns business rules, repositories own parameterized SQL, and integrations isolate external APIs. Use Pino redaction; no console.log. Document endpoint URL, audience, permissions, validation, request/response examples, error codes and tests in docs/api; append build-record with actual results. Use fictional fixtures. Run lint, tests, migration checksum and security verification; never claim unexecuted tests passed. Inspect existing implementation first and modify rather than duplicate.

The original plan's Google sign-in, parent portal, public website, staff mobile mode and external integrations are preserved as proposed scope, not newly confirmed requirements. Reconcile their access model with the actual PRD before implementation. GPS and selfie checks are evidence, not proof of physical presence; use fresh server-issued challenge, short validity, privacy notice, restricted access and retention, and audited manual corrections. Do not claim spoof-proof attendance.

**Commercial milestone:** validate with real coaching/school owners; release operator provisioning, owner/teacher permissions, student registration, fees, attendance, QR joining and basic mobile dashboard first. Advanced exams, website templates and other enhancements follow pilot feedback. Aim for ten paying institutes; pricing and rollout dates are assumptions.

**Status:** planning only. No code, database connection, migration or test execution is asserted by this document. The original Education PRD and its actual repository architecture files were not provided for independent inspection; reconcile them before coding.
