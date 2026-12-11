# Education SaaS — Architecture v2.2

## 1. System boundaries
One modular Express backend and worker, React/Vite operator and institute portals, Next.js public website engine, React Native Expo student app. Staff mobile mode and parent portal are proposed pending owner confirmation. npm workspaces. Main PostgreSQL database is the control plane and shared tenant store; dedicated databases are tenant stores only. Redis/BullMQ is ephemeral queue/cache infrastructure, not source of truth. Private S3 for evidence and documents. External providers behind integration adapters.

## 2. Layering
`api/v1/routes -> middleware -> Joi -> controller -> service -> repository/integration -> database`. Coarse rate limiting precedes parsing; verified account rate limiting follows validation. Services own transactions; repositories own parameterized SQL. `api -> modules -> shared -> config`; modules may call other module services, not repositories (narrow auth hash-read exception). See AI_RULES.md. Central routing and auth use narrow service roles, never tenant runtime privileges to read secrets.

## 3. Hybrid database architecture (binding)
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
- Branches (tenant 0009): an institute (organisation) has one or more `edu.branches`, exactly one active default. Branch-owned tables carry `branch_id` with a composite FK; anchor rows (standards, courses, students, teachers, ...) take the request's write branch or the default branch, and child rows always inherit their parent's branch (trigger `edu.assign_branch`). A RESTRICTIVE policy limits `edu_app` to `app.branch_scope` ('' or '*' = every branch, else a list of ids), on top of the institute policy. The middleware sets the scope from `member_branch_access` (members holding `institute:access_all_branches` see all); `X-Branch-Id` may narrow it to one accessible branch and is never trusted otherwise. System jobs and operator work run unscoped; plan-limit counts lift the scope (`withAllBranches`). Central memberships, academic sessions, parents and staff attendance are not branch-scoped.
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


## 4. Runtime data ownership
Platform tables: operator_users, users (central identity), institute_members, institutes, institute_domains, institute_database_configs, roles, permissions, role_permissions, user_sessions, otp_challenges, subscription_plans, subscriptions, platform_payments, module_catalog, institute_module_entitlements, provisioning_jobs, invitations, outbox, audit_logs. Tenant tables: edu.institutes, local users and memberships, institute_settings, attendance settings, academics, students, teachers, parents, fees, receipts, staff/student attendance, website configuration, exams, assignments, materials, timetables, notifications. No foreign key across databases; local IDs are stable UUIDs. Central membership controls access; never duplicate passwords or refresh tokens into tenant databases.

## 5. Auth and domain boundaries
Operator JWT aud operator; institute owner/teacher aud institute; student aud student; optional parent aud parent. Public routes have no user session but require verified active tenant and public-only fields. Host resolution uses trusted ingress and registered domain; reserve system slugs; wildcard DNS/TLS in production, `<slug>.localhost:5173` locally. Custom domain verification before activation, reject unknown host. Never build reset links from untrusted host. A shared API hostname uses validated central membership and tenant selection, not Origin as identity. Browser cookies host-scoped HttpOnly Secure, CSRF and Origin checks; mobile SecureStore. No wildcard credentialed CORS. Public website cache keyed by verified institute/domain and version; never cache authenticated data.

## 6. Async and integrations
Transactional outbox per database; dispatch after commit, idempotency keys include institute and event ID. Workers resolve fresh institute context and reject suspended/incompatible tenants. Payment webhooks verify raw-body signature, merchant/order association, amount and event uniqueness before mutation. Platform SaaS payments and institute student fees have separate ledgers and settlement. No external HTTP inside database transaction. Stage uploads with cleanup on failed commit; signed downloads require fresh authorization. Redis keys include institute and purpose. Provider acceptance is not proof of delivery.

## 7. Operational gates
Explicit CLI migration target, owner role separate from runtime; boot checks roles/schema only. Fail closed for missing/empty context (use NULLIF(current_setting('app.institute_id', true), '')::uuid); use USING and WITH CHECK. Bound pool budget per process and across workers. Tests must cover platform/shared/two dedicated stores, cross-tenant IDs, RLS on reused clients, credential rotation, partial provisioning, worker/webhook routing, backups and restore. Deployment requires secret scanning, lint, integration tests, staging smoke tests, verified HTTPS and documented rollback/roll-forward. No live credentials or migrations executed by this documentation.
