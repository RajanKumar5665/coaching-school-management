# Student Module

## Purpose

Student records with DB-assigned codes (`STU-00001` from `edu.next_institute_counter`), placement, parents and status changes (transfer, withdrawal, alumni).

## Exports for other modules

- `createStudentRecord(ctx, payload)` - inside an open transaction; used by admissions.
- `findVisibleStudent`, `requireStudent`, `listActiveStudentsInGroup`.

## Notes

- Registers the STUDENTS usage counter with the subscription module, so plan limits count real student rows without subscription reading this table.
- Photos and documents: `student-document.*`. Bytes go to `integrations/storage` (server-generated keys), metadata to `edu.student_documents`; one live photo per student (partial unique index); signed, short-lived download links only.
- Bulk import: `student-import.*`. Upload -> `edu.student_import_jobs` (QUEUED) -> processed in-process and by `npm run imports:process`. All rows are validated with `createStudentSchema` first; students are created in one transaction only when every row passes.
- ID cards: `student-id-card.*` builds PDFs with `shared/utils/pdf.util.js` (single card, or A4 sheets per section/batch: ten landscape or nine portrait cards). The ID card document settings choose the layout (`portrait` is the default template), the logo, a signature and the footer line.
- Transfer certificates (document module) set an `ACTIVE` student to `TRANSFERRED` when issued.
- Promotion (schools): `student-promotion.*`. A section is promoted in one transaction: each student is promoted to a section of another class, detained in a section of the same class, or graduated (becomes an alumnus). Students move to the chosen next session and their roll numbers are cleared. Every decision is kept in the append-only `edu.student_promotions`; a student leaves a session only once (unique index).
- Extra batches (coaching): `batch-enrollment.*`. `students.batch_id` stays the main batch (and the roll number belongs to it); `edu.batch_enrollments` adds more batches until an enrollment is ended. `inBatchSql` / `inAnyBatchSql` are the single definition of "student is in batch B" and are used by student lists and scope, attendance rosters and reports, and homework.
- Student sign-in: `student-account.*`. `POST /students/:studentId/sign-in` (`institute:manage_students`) gives an active student with an email a `STUDENT` membership (central), mirrors it to the tenant store, grants the student's branch, links `students.user_id` (once) and sends an activation invitation (or an access notice if the account already has a password). A failed tenant step removes the central membership again. The student then signs in on the student app (`/student`, see the student-portal module).
- Roll numbers: numbers the active students of a section or batch 1..n by name or admission date (`POST /students/roll-numbers`).

## Student app invitation link

`POST /institute/students/:studentId/sign-in/link` (manage students) returns a copyable activation link for a student who has a sign-in but no password yet: `/<web-address>/student/activate#token=…`. `409` before **sign-in** is given and after the student has set a password; `404` for students the caller cannot see.
