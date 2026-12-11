# Homework Module

## Purpose

Homework and assignments (master prompt §20) for a school section or coaching batch and one subject: instructions, attachments, a deadline, optional maximum marks and whether late work is accepted. Tables `edu.homework`, `edu.homework_submissions` and `edu.homework_files` (tenant migration `0012`), branch-scoped through the section or batch. Needs the `academics` and `assignments` modules.

## Who may do what

- **Set, edit, close, remove, attach files, record and review:** academic managers (`institute:manage_academics`) for any class; a teacher with `academic:manage_assignments` only for a subject they are allocated in that section or batch, or for any subject of the section they are class teacher of.
- **Read:** academic managers, teachers (their classes) and student managers. Finance and admission staff do not see homework.

## Rules

- The subject must belong to the class or course (or be shared). A new deadline must lie in the future.
- One submission per student. Staff record work handed in on paper or by message, optionally with a scanned file; work after the deadline is accepted from staff but flagged late. Students hand in their own work in the student app (Phase 9, `/api/v1/student/homework`) through the same service path, with the deadline enforced (`409 DEADLINE_PASSED` unless late work is accepted); they attach files after handing in, and see only their own submission, marks and feedback.
- The roster shows every active student of the class: `PENDING` (deadline ahead), `MISSING` (deadline passed), `SUBMITTED`, `REVIEWED` or `RETURNED`.
- Review: `REVIEWED` with optional marks (needs maximum marks, never above it) and feedback, or `RETURNED` for redo (feedback required); returned work can be handed in again. A reviewed submission can be re-marked but not changed. The maximum cannot drop below marks already given.
- Closed homework takes no more submissions; reviews continue. Removing homework is a soft delete.
- Files: PDF, JPEG, PNG or WebP (sniffed from the bytes), up to 10 MB; at most 10 attachments per homework and 5 files per submission. Bytes go to private storage under server-generated keys; downloads are short-lived signed links.
- Every change is audited and versioned (`version`, `409 STALE_RESOURCE`).

## Notifications

WhatsApp and other homework notifications are not sent yet: they belong to the central notification engine (Phase 10), which will read these tables.

## Exports

- Student app: `listOwnHomework`, `getOwnHomework`, `submitOwnHomework`, `addOwnSubmissionFile`, `getOwnFileDownload` (the signed-in student only).

- `homeworkSummary(ctx)` - dashboard block (open homework, due this week, waiting for review).
