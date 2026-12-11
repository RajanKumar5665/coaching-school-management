# Student Portal Module

## Purpose

The student application (Phase 9): what a signed-in student sees on `/api/v1/student/*`. The page is `/student` in the web app (phone first; `/exam` still works). The module reuses the existing modules (timetable, calendar, attendance, fees, documents, examinations, notices) and adds two things:

- `edu.student_portal_state`: when the student last opened their notifications (tenant migration `0018`).
- The notification list.

## Whose record

`own-student.js` finds the student linked to the signed-in account (`students.user_id`). Every service function works on that record, never on an id sent by the client.

- Another student's invoice, receipt, order, certificate, homework file or practice quiz returns `404`.
- A student who has left (`TRANSFERRED`, `PASSED_OUT`) can still read their profile, attendance, fees, certificates and notifications.
- Timetable, homework, tests and practice need an `ACTIVE` record.
- RLS also limits every query to the institute and the student's branch.

## Endpoints and gates

| Area                         | Path                                                                                                            | Module(s)                                         | Permission                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------- |
| Home, profile, ID card (PDF) | `GET /home`, `/profile`, `/id-card`                                                                             | —                                                 | `student:view_own_profile`    |
| Timetable                    | `GET /timetable` (section, or main and extra batches)                                                           | academics, timetable                              | `student:view_own_profile`    |
| Calendar                     | `GET /calendar?from&to` (default 90 days, at most 400)                                                          | timetable                                         | `student:view_own_profile`    |
| Attendance                   | `GET /attendance?month=YYYY-MM` (marks, totals; percentage counts late as present)                              | student_attendance                                | `student:view_own_attendance` |
| Fees                         | `GET /fees`, `/fees/receipts/:id`, `POST /fees/invoices/:id/pay`, `/fees/orders/:id/verify`                     | fees                                              | `student:view_own_fees`       |
| Homework                     | `GET /homework`, `/homework/:id`, `PUT …/submission`, `POST …/submission/files`, `GET …/files/:fileId/download` | academics, assignments                            | `student:submit_assignments`  |
| Tests and results            | `/exams/*` (Phase 7B), `GET /exams/results/:examId/marksheet` (PDF)                                             | academics, examinations (+ documents for the PDF) | `student:take_exams`          |
| Certificates                 | `GET /documents`, `/documents/:id/pdf` (issued or cancelled only, from the issue-day snapshot)                  | documents                                         | `student:view_own_profile`    |
| Notifications                | `GET /notifications`, `POST /notifications/seen`                                                                | —                                                 | `student:view_own_profile`    |
| Notice board                 | `GET /notices`                                                                                                  | notifications                                     | `student:view_own_profile`    |
| Practice quizzes             | `GET/POST /practice`, `GET /practice/:id`, `POST /practice/:id/submit`                                          | ai_questions                                      | `student:take_exams`          |

`GET /home` returns `features`: which of these parts the student can use. The app hides the rest, and the server checks every call again.

## Payments

Online payment uses the fee module's Razorpay order, with the same settlement path as staff payments and the webhook. It is offered only when Razorpay is configured on the server, and only for the student's own open invoices.

## Notifications

The list is built from the records themselves; nothing is copied. Only the time the student last opened it is stored, which gives the unread count. It holds:

- notices addressed to the student
- events from the last 60 days:
  - homework assigned to the class
  - homework checked or returned
  - published results
  - issued certificates
  - new invoices
  - payments

Each kind appears only while its module and permission allow it. WhatsApp, SMS, email and push messages belong to Phase 10.
