# Examination Module

## Purpose

Examinations and results. Phase 7A: grading scales, exams with one paper per subject, marks entry per section or batch, review, publication with frozen results, printable marksheets and a signed-out result check. Tables `edu.grading_scales`, `edu.grading_scale_bands`, `edu.exams`, `edu.exam_papers`, `edu.exam_marks` and `edu.exam_results` (tenant migration `0015`); the module is enabled by platform migration `0023`. Exams take the branch of their class or course; papers, marks and results take the exam's. Needs the `academics` and `examinations` modules.

Phase 7B adds online tests: a question bank (`edu.questions`), online papers (`edu.exam_papers.mode = 'ONLINE'` with a duration and an answer window), the paper's questions (`edu.exam_paper_questions`, copies of bank questions), attempts (`edu.exam_attempts`) and saved answers (`edu.exam_attempt_answers`). Tenant migration `0016`.

## Who may do what

- **Set up, review, publish, withdraw, see results and marksheets:** `academic:create_exams` (owner and principal by default; grantable to teachers).
- **Enter marks:** `academic:create_exams` for every sheet; `academic:evaluate_exams` only for a subject the teacher is allocated in that section or batch, or any subject of the section they are class teacher of. Teachers see an exam once marks entry opens, and only if they hold a sheet in it.
- **Grading scales:** anyone with either permission reads them; `academic:create_exams` changes them.

## Flow

`DRAFT` → `MARKS_ENTRY` → `REVIEW` → `PUBLISHED`.

- **Draft:** name, type, dates, class (school, every section) or course (coaching, every batch or one batch), optional session and grading scale (else the institute default). Only a draft may be deleted or change its class or course.
- **Papers:** one per subject of the class or course (or a shared subject), with date, maximum and pass marks. Added or changed in draft and marks entry; removed only while no marks exist. The maximum cannot drop below marks already entered (database check).
- **Marks entry:** a sheet per paper and section or batch lists the active students. Each student gets marks (0 to the maximum) or Absent. Rows carry versions; a save with a stale row rolls back entirely (`409 STALE_RESOURCE`).
- **Review:** refused while any student lacks marks in any paper (the error lists missing counts per subject). Marks are then locked: the database refuses changes unless the exam is in marks entry (`409 IMMUTABLE_RECORD`). Review can be reopened to marks entry.
- **Results** (computed in SQL): total, maximum, percentage, grade from the scale's bands (overall and per paper), Pass, Fail (any paper missing, absent or below pass marks) or Absent (absent in every paper), and rank by total (ties share a rank; absentees unranked). Before publication the results are provisional; paper statistics show entered, absent, average, highest, lowest and passed.
- **Publish:** freezes each student's result as a new round in `edu.exam_results` with name, class, subject breakdown and a random 12-character verification code. Published rows cannot be changed or deleted (trigger plus grants).
- **Withdraw:** needs a reason; the round stays on record marked superseded (its codes then verify as superseded) and the exam returns to review. Publishing again creates the next round with new codes.
- Every change is audited.

## Public result check

`POST /api/v1/public/results/lookup` (institute code, student code, date of birth) returns the student's current published results; `GET /api/v1/public/results/verify/:instituteCode/:code` checks a marksheet. No token: the institute code resolves only for an active institute with the module enabled. Every miss gives the same `404`, and both are rate limited per address and per student or institute. The web app page is `/results?institute=<code>`.

## Online tests (Phase 7B)

- **Question bank** (`academic:create_exams`): per subject, single choice, multiple choice, true/false or numeric (with a tolerance). Each has marks, minus marks for a wrong answer (never more than the marks), difficulty, topic and an explanation for staff. Edits are versioned; changing the options needs the correct answer again. Retired questions stay in tests that already use them but cannot be added to new ones. Rules for storing, checking and grading answers are in `online-exam.helper.js` (pure, unit-tested).
- **Online paper:** a paper added with mode `ONLINE`, opening and closing times and a duration. Questions are copied from the bank (same subject, active); the paper's maximum becomes the total of its questions, and pass marks above a smaller total are lowered to it. The mode never changes; remove the paper and add it again instead. Marks entry cannot open while an online paper has no questions.
- **Frozen once started:** after the first attempt the database refuses any change to the paper's questions (`409 IMMUTABLE_RECORD`). Duration, opening time and shuffling are then fixed; the closing time may only move later. A paper with attempts cannot be removed.
- **Taking it** (student portal, below): one attempt per student and paper, started only inside the window while the exam is in marks entry. The deadline is the server's: the earlier of start + duration and the window's close. The question order is shuffled per student when the paper says so. The test never sends answers or explanations to the student. Answers are saved one at a time; the database refuses an answer to a submitted attempt or after the deadline.
- **Grading:** on submit, or when the deadline has passed (opening the attempt, `npm run exams:finalize`, or sending the exam for review), the attempt is graded: marks for a correct answer, minus marks for a wrong one, nothing for no answer. Multiple choice is all or nothing. The score, kept to 0..maximum, becomes the student's marks for the paper (remark "Online test"). Typing marks for an online paper is refused.
- **Review:** refused while an online test is still open. Attempts left running are graded, and students who never started are marked absent. The rest of the flow (results, publication, marksheets) is the same as for paper exams. Students see their own published results in the portal; they do not see a score before publication.
- **Staff views:** the paper's questions with the correct answers, and an attempts list (started, status, timed out, answered, score).

- Bank questions drafted by AI (ai-question module) are saved through the same `addBankQuestion` path as hand-written ones, so every bank rule applies; the audit records the source.

## Student portal

`/api/v1/student` (token audience `student`, `X-Institute-Id` header). The membership must have the `STUDENT` role and `student:take_exams`, and every call works on the student record linked to the account (`students.user_id`), never on an id sent by the client. Another student's attempt is "not found". The staff portal refuses `STUDENT` and `PARENT` memberships whatever token they hold.

- `GET /exams/tests`: online tests of exams in marks entry that the student sits, with window and attempt state.
- `POST /exams/papers/:paperId/attempt`: start, or resume the attempt already started.
- `GET /exams/attempts/:attemptId`, `PUT /exams/attempts/:attemptId/answers` (`{ paperQuestionId, answer }`, `null` clears), `POST /exams/attempts/:attemptId/submit`.
- `GET /exams/results`: the student's current published results.
- `GET /exams/results/:examId/marksheet` (Phase 9, also needs the documents module): the student's own numbered marksheet PDF.

Staff give a student a sign-in from the student's record (`POST /institute/students/:studentId/sign-in`, see the student module). The web app page is `/student` (the student app; `/exam` still works).

## Not yet

Result notifications come with the notification engine (Phase 10). Numbered marksheet and report card PDFs are in the document module (`GET /institute/documents/marksheets/:examId`); the browser-printed marksheet stays as it is.

## Tests

`tests/suites/examinations.suite.js`, `tests/suites/online-exams.suite.js` and `tests/suites/student-app.suite.js` (both database modes); `tests/online-exam-helper.test.js`.
