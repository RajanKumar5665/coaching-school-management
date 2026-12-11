# Education SaaS — Product Requirements Document v2.0

## Purpose and status
Commercial multi-tenant platform for Indian coaching institutes and schools. One Operator can onboard multiple institutes, each with its own branded workspace, website, users and subscription. Objective: validate demand and reach ten paying institutes. This reconstructed PRD uses the supplied implementation plan and prior user requirements; the original PRD v1.1 was not provided. Proposed features below are not evidence of customer validation.

## Users and applications
| Actor | Access and responsibility |
|---|---|
| Operator | Private operator web; onboard, configure domains/database/plans/modules, suspend, support and audit |
| Institute Owner | Institute web (desktop/tablet/mobile browser); manage teachers, permissions, students, academics, fees, attendance, website |
| Teacher | Owner-created account, institute-scoped permissions; assigned classes/batches, attendance, exams, materials; cannot create teachers or change ownership |
| Student | Expo mobile only for authenticated student workflows; QR join, attendance history, fees, learning and notices |
| Parent (proposed) | Linked-child read-only access; separate audience, subject to approval |
| Public visitor | Branded public website, admissions enquiry only |

The three principal account categories are Operator, Institute and Student; teacher is an institute role. Parent access is an extension, not an approved additional principal account type. Operator is securely bootstrapped, not publicly registered. Owner is invited by Operator. Owner creates teachers; mobile/password login is required for institute staff. Student mobile OTP + QR enrollment; optional Google and email login from the original plan require confirmation.

## Product scope and priorities
| Module | MVP | Later / conditional |
|---|---|---|
| Operator | Create institutes, database mode, slug, owner invite, plan/module, suspension | Advanced analytics/support |
| Academics | School classes/sections and coaching courses/batches, subjects, assignments of teachers | Advanced scheduling |
| Students | Admission approval, profile, enrollment QR, mobile dashboard | Excel import, ID cards, transfer |
| Attendance | Student attendance, staff GPS check-in/out at saved institute location with fresh photo at each event | Advanced reporting, multi-shift options |
| Fees | Fee structures, due amounts, offline payments, receipts, reports | Online payments, installments/refunds/discount automation |
| Websites | Wildcard subdomain and basic branded site, enquiry | Multiple templates, verified custom domains |
| Learning | Basic notices and timetable | Exams, results, assignments, study materials |
| Notifications | Essential admission/fee/attendance alerts | WhatsApp, SMS automation and preferences |
| Parent | Not required for first sale | Linked child portal pending approval |

Both SHARED and DEDICATED routing foundations are mandatory before pilot. Shared uses main database; Operator manually creates and migrates dedicated databases and enters connection URL. No automatic migrations during institute creation. See AI/ARCHITECTURE.md.

## Business rules and journeys
Operator creates institute with school/coaching type, owner contact, unique slug, mode, plan and modules. Backend verifies configuration, initializes tenant, activates and invites owner. Owner configures academic structures, staff, location, attendance policy and enrollment QR. Student scans QR, installs app if needed, rescans or enters approved recovery code, verifies mobile, submits admission, receives access only after approval. Teacher records student attendance for assigned classes. Staff independently provide fresh location and camera photo at check-in and check-out within saved geofence; server rejects invalid accuracy/location. No continuous tracking. Owner reviews corrections with reasons. Fees use verified ledger; receipts generated after commit. Public visitor may submit enquiry, never access student data.

## Monetization and validation
Proposed monthly plans: Starter ₹499 (100 students), Growth ₹999 (500), Professional ₹2,499 (2,000). Dedicated database, setup and messaging may be priced separately. Prices and limits are assumptions. Interview 15 owners, recruit 3–5 pilot customers, track onboarding completion, active institute usage, paid conversions and retention. Do not expand into unrelated products before pilot feedback.

## Non-goals and open decisions
No separate deployment per institute, automatic database provisioning, unrestricted operator access to private student data, AI features or microservices for initial release. Confirm staff attendance native/mobile web surface, parent access, optional Google/email auth, messaging/storage providers, retention periods, subscription grace, GPS radius and accuracy, fee/refund policy, and website custom domain timing. Legal/privacy review required before processing minors' data or staff photos. Success: secure onboarding of shared/dedicated institutes, owner/teacher workflows, student mobile joining, reliable fees/attendance, tested isolation, backups and first paying customers.
