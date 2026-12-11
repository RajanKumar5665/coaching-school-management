# Education SaaS — Software Requirements Specification v2.0

Planning baseline reconstructed from the supplied master plan; not a copy of the unprovided original SRS. PRD.md defines scope; AI/ARCHITECTURE.md defines binding technical controls; IMPLEMENTATION_PLAN.md defines phase gates.

## 1. Functional requirements
| ID | Requirement | Acceptance |
|---|---|---|
| FR01 | Operator bootstrap, login, MFA, session revocation | No public registration; wrong audience denied |
| FR02 | Create institute, select SHARED/DEDICATED, plan, modules, slug, owner | Dedicated URL verified, encrypted, no runtime migrations; activation only after initialization |
| FR03 | Owner invitation and staff management | Single-use expiring invitation; teacher cannot create teacher or elevate own permissions |
| FR04 | Tenant/domain resolution | Unique slug, wildcard domain, verified custom domain if enabled, unknown host rejected |
| FR05 | Academic structures | School sessions/classes/sections; coaching courses/batches; subject and teacher allocation |
| FR06 | Student admission and QR | Expiring revocable enrollment token; mobile verification, approval, correct tenant; app install recovery |
| FR07 | Student management | Search/pagination, scoped profiles/documents; import and ID card when enabled |
| FR08 | Student attendance | Assigned class/batch, present/absent/late, audited corrections, database aggregated reports |
| FR09 | Staff GPS attendance | Saved location + fresh separate camera photo for each check-in/out; reject outside radius, poor accuracy and duplicate/open session |
| FR10 | Fees | Fee plans, invoices, offline payment, remaining balance, receipts; online and refund if enabled |
| FR11 | Student app | Home, classes, attendance, profile, fees, receipts, notices; additional screens when modules enabled |
| FR12 | Public website | Tenant-specific branding, courses, faculty, admissions, gallery, notices, contact; rate-limited enquiry |
| FR13 | Exams | Scheduling, timed attempts, question bank, grading/results; server deadline and scoped ranking |
| FR14 | Assignments/materials | Scoped publication, submissions, deadlines, attachments, grading |
| FR15 | Timetable | Class/batch schedules, conflicts, holidays and cancellation |
| FR16 | Parent (conditional) | Verified link to student; access only linked children |
| FR17 | Notifications | Tenant preferences, event outbox, retries, delivery statuses, approved templates |
| FR18 | Subscription/module entitlements | ENABLED/DISABLED/COMING_SOON, limits, grace/suspension; direct API calls enforced |
| FR19 | Audit and reports | Authorized aggregates, immutable sensitive activity logs, unauthorized metrics omitted |
| FR20 | Database lifecycle | Verification, recheck, credential rotation, retry, schema compatibility, no fallback |

## 2. Detailed workflows and invariants
### Provisioning
See AI/ARCHITECTURE.md for exact staged provisioning, API endpoints and failure recovery. Status PROVISIONING -> ACTIVE or PROVISIONING_FAILED; retry is idempotent. Suspension blocks normal tenant access; recovery and authorized export policy must be specified. A dedicated database cannot be reused for another institute. Changes of database mode for existing institutes require separate maintenance approval.
### Identity
Operator invitation binds contact and institute, digest stored, one-time expiry. Owner chooses password. Staff mobile/password; student OTP and enrollment QR are distinct. QR does not contain passwords or personal records. Enrollment creates pending admission, not active membership until approval. Central sessions are audience-scoped, rotated, revoked on replay. Parent/Google sign-in conditional. Teachers only operate assigned classes/permissions.
### Attendance
Student classroom attendance is distinct from staff time tracking. Staff settings store latitude/longitude, radius, accuracy, working windows, late/half-day policy, breaks and evidence retention. Backend issues short-lived event challenge, records server time, verifies fresh GPS and photo and calculates Haversine distance. Check-out requires open session and independently validated location/photo. Database partial uniqueness prevents two open sessions; transaction protects daily/shift policy. Store private object key and evidence hash; reject exact duplicate image, but do not claim this proves liveness or prevents spoofing. Corrections require reason, approval and audit. Retention worker deletes expired evidence and coordinates under approved policy. No background location tracking; no gallery upload in native attendance capture. GPS errors and denied permissions offer clear retry/correction flow.
### Billing
SaaS subscription and student fee payments are separate. Amounts integer paise; invoice/receipt numbers database-assigned; balance from ledger, not client values. Payment records idempotent, verified merchant/order/amount; ledger immutable, refunds/adjustments compensating. Concurrent payments cannot over-allocate. Receipt generated after commit; owner records offline payment with audit. Online settlement to institute merchant via approved provider configuration.

## 3. API contract
All paths under /api/v1; versioned controllers, shared business services. Full endpoint docs required before done. This is a route inventory, not final field-level OpenAPI.
| Group | Representative routes |
|---|---|
| Operator auth | POST /operator/auth/login, /operator/auth/refresh, /operator/auth/logout |
| Institute/student auth | POST /auth/login, /auth/otp/send, /auth/otp/verify, /auth/refresh, /auth/logout |
| Provisioning | POST /operator/database-connections/verify, /operator/institutes, /operator/institutes/:id/provisioning/retry |
| Database | GET /operator/institutes/:id/database; POST /operator/institutes/:id/database/rotate, /reverify (same database prefix) |
| Platform | /operator/plans, /operator/subscriptions, /operator/domains, /operator/institutes/:id/modules |
| Institute | /teachers, /students, /classes, /courses, /batches, /subjects, /admissions, /attendance |
| Staff attendance | GET/PATCH /institutes/attendance-settings; POST /staff-attendance/check-in, /staff-attendance/check-out; /staff-attendance/my-attendance, /history, /reports, /correction-requests |
| Enrollment | /qr-invite, /admissions; /student/profile and student-scoped learning/fee routes |
| Fees | /fees, /payments, provider webhook endpoint with verified raw body |
| Website | GET /websites/resolve, /websites/config; POST /public/enquiries |
| Academic extensions | /examinations, /assignments, /materials, /timetables, /parents |

Success `{success:true,message,data,meta?}`; failure `{success:false,message,error:{code,details?}}`. Pagination data array and meta.pagination; max 100. Stable codes include VALIDATION_ERROR, UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, STALE_RESOURCE, MODULE_DISABLED, PLAN_LIMIT_REACHED, TENANT_DATABASE_UNAVAILABLE, TENANT_SCHEMA_INCOMPATIBLE, OUTSIDE_GEOFENCE, GPS_ACCURACY_INSUFFICIENT, ATTENDANCE_ALREADY_OPEN. Define exact mapping in shared constants, no raw SQLSTATE. Use 400/401/403/404/409/429/503 appropriately, avoid existence leaks. All writes require permission, membership, entitlement and server-owned state transitions.

## 4. Non-functional requirements
- Confidentiality: institute_id filters, composite FKs, FORCE RLS, restricted roles, transaction-local context in both modes; central session and permission enforcement. Vendor secrets write-only with MFA/reauth, verified TLS, egress allowlist, authenticated encryption, no raw secrets in logs.
- Reliability: finite timeouts, idempotent provisioning/queues/webhooks, bounded connection pools, no fallback, recovery from partial commits, tested main and dedicated backup/restore. Define RPO/RTO before launch.
- Performance: pagination, indexed scoped filters, batched reads, database counts, load test auth/attendance/website/exams; targets established from pilot rather than invented SLAs.
- Accessibility: responsive web/tablet, keyboard and labelled inputs, clear errors, readable contrast; mobile network failure handling and secure session storage.
- Privacy: collect minimum necessary data; access-controlled evidence and student documents, retention and deletion policy, consent/privacy review for minors and staff, no unauthorized public exposure.
- Operations: dev/staging/prod separation, explicit manual migrations, CI lint/tests/secret scan, audit/log redaction, HTTPS, monitoring and rollback plan.

## 5. Release verification matrix
| Test | Expected |
|---|---|
| Two shared + two dedicated institutes | No cross-tenant reads/writes or routing |
| Missing tenant context / reused connection | RLS fails closed, no context leak |
| Invalid/duplicate/privileged dedicated DB | Reject before activation |
| Dedicated outage | Controlled 503, no shared fallback |
| Provisioning crash and retry | One institute, one identity, one invitation after activation |
| Credential rotation concurrent requests | Same DB identity, bounded pools, retired pool drained |
| JWT audience and refresh replay | Denied/revoked |
| QR expiry/reuse/approval | Invalid enrollment denied; no access before approval |
| Staff check-in race, outside radius, poor accuracy, duplicate photo, missing check-in | Rejected; valid check-out calculated server-side |
| Duplicate payment webhook and concurrent payment | One ledger event; correct balance |
| Disabled module or unauthorized report | Deny/omit data |
| Public hostname/cache and parent links | Correct institute only; no private records |
| Upload, signed URL and retention | Scoped access and deletion under policy |
| Migrations, backup restore, security headers/logs | Verified in real PostgreSQL and staging |

Every phase requires actual tests and build-record evidence. This specification does not assert any code has been written or tests run.
