# Document Module

## Purpose

Documents (Phase 8): certificates that go through approval, numbered marksheet and report card PDFs, document numbering and document history. Tables `edu.issued_documents`, `edu.document_events`, `edu.document_number_series` and `edu.marksheet_numbers` (tenant migration `0017`); the `documents` module is enabled by platform migration `0024` and is available on dedicated databases.

Settings come from the institution module (`edu.document_settings`, set up on **Documents and signatures**): number prefix, digits, year in the number, yearly reset, template, logo, footer, signature, stamp and signature position. ID cards (student module) use the ID card settings too.

## Certificates

| Type                            | Institute | Asks for                                                                                                                                                                                                 |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRANSFER_CERTIFICATE`          | School    | Date of leaving, reason, promotion; optional last class, last exam and result, conduct, nationality, working days and days present, a note on unpaid fees, remarks. Templates `classic`, `state-format`. |
| `BONAFIDE_CERTIFICATE`          | School    | Purpose; remarks. Only for a student who is `ACTIVE`.                                                                                                                                                    |
| `CHARACTER_CERTIFICATE`         | School    | Conduct (default Good), studied up to; remarks.                                                                                                                                                          |
| `COURSE_COMPLETION_CERTIFICATE` | Coaching  | Completed on; course (default the student's course), performance, remarks.                                                                                                                               |

Everything else printed comes from the student's record: name, code, gender, date of birth (also in words), admission date, class or course and batch, session, father's, mother's or guardian's name.

## Workflow

`DRAFT` → `PENDING_APPROVAL` → `ISSUED`, with `REJECTED` (back to the requester with a note) and `CANCELLED`.

- **Who:** `documents:issue` drafts, edits, sends for approval and recalls. `documents:approve` also approves (from a draft or from waiting), rejects (note required) and cancels (reason required). Owners, principals and branch admins have both; owners can grant `documents:issue` to teachers. Members see the documents of students in their branches (RLS). Endpoints check the permission and the service checks it again.
- **Editing:** only drafts and rejected documents; editing a rejected one makes it a draft again. A document waiting for approval must be recalled first.
- **Issuing** numbers the document from its type's series and settings (for example `TC/2026/0001`; with yearly reset the series restarts each calendar year in India time). It gives a 12-character verification code and freezes a snapshot: institute details, student details and the settings used (template, logo, footer, the signature and stamp that were active and allowed on this type). The snapshot is what every later download prints, so later changes to the student or settings do not change an issued certificate.
- **Transfer certificate:** one that is not cancelled per student (database unique index). Issuing it is refused while the student has unpaid fees, unless the certificate carries a note on the dues; the amount due at issue is kept in the snapshot. On issue an `ACTIVE` student becomes `TRANSFERRED` with the certificate number as the reason. Cancelling the certificate does not make the student active again.
- **Cancelling** keeps the number (never reused) and the PDF, which then prints a "Cancelled" banner with the reason. A new transfer certificate can follow a cancelled one.
- **Database guards** (`edu.issued_documents_guard`): only the steps above are allowed; an issued document can only be cancelled (no other column may change); a cancelled one never changes; nothing is deleted (no `DELETE` grant). History rows are append-only (`SELECT, INSERT` only). Stale versions give `409 STALE_RESOURCE`.
- **History** (`edu.document_events`): created, updated, submitted, recalled, rejected, issued, cancelled and every download of an issued document, with who and when. Every change is also audited.

## PDFs

In-house PDF writer (`shared/utils/pdf.util.js`, Helvetica, WinAnsi text). `document-render.js` draws:

- **Certificates:** `classic` (framed, centred) or `modern` (coloured band) header with logo, title, number and date, body, signature (image, name and designation from the asset, else the profile's authorised signatory), stamp, footer text and the verification line. A draft downloads as a preview with a "not valid" banner and no number.
- **Marksheets / report cards** (`GET /documents/marksheets/:examId[?studentId=]`, needs the `examinations` module and `documents:issue`, `documents:approve` or `academic:create_exams`): one page per current published result with the subject table, totals, percentage, grade, result, rank and the result's verification code. The first download of a result gives it the next number of the marksheet series (`edu.marksheet_numbers`); later downloads reuse it. A corrected (re-published) result is a new result and gets a new number. School institutes print "Marksheet", coaching institutes "Report card".

## Public check

`GET /api/v1/public/documents/verify/:instituteCode/:verificationCode`: issued or cancelled certificates of an active institute with the documents module enabled. Returns the type, number, student name, code and class, issue date and whether it is still valid. Same rate limits and single `404` answer as the public result check. The web app page `/results?institute=<code>` checks marksheet codes first, then certificates.

## API (`/api/v1/institute`)

`GET /documents/types`, `GET /documents/counts`, `GET /documents` (filters: status, type, student, search on name, code or number), `POST /documents` (`submit: true` sends it for approval at once), `GET /documents/:id` (with history and the actions the member may take), `PUT /documents/:id`, `POST /documents/:id/submit|recall|approve|reject|cancel`, `GET /documents/:id/pdf`, `GET /documents/marksheets/:examId`.

## Student app (Phase 9)

A student sees only their own issued or cancelled certificates (`certificatesForStudent`) and downloads them from the issue-day snapshot (`studentCertificatePdf`); drafts and requests waiting for approval stay with staff. Students also download their own numbered marksheet through `marksheetPdf(ctx, examId, { studentId })`.

## Tests

`tests/suites/documents.suite.js` (both database modes).
