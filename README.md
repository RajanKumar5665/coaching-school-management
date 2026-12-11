# Northstar Education SaaS — how to run and use it

A multi-tenant management system for schools and coaching institutes:

- **Web app** (`frontend/web`): one app with a protected portal per route:
  - `/operator`: operator console. The platform team onboards institutes and manages plans and billing (password and authenticator code).
  - `/`: institute portal. Owners and teachers run the institute day to day.
  - `/student`: student app. `/results`: public result check. `/activate`: set a password from an invitation.
- **API** (`backend`): Node.js, Express 5 and PostgreSQL.

Rules and architecture: `backend/docs/spec/AI/AI_RULES.md` and `backend/docs/spec/AI/ARCHITECTURE.md`. Each backend module has a `README.md` in `backend/src/modules/<module>/`.

---

## 1. Set up

**You need:** Node.js 22+, npm 10+, and PostgreSQL with the runtime roles (`edu_app`, `edu_operator`, `edu_api`, `edu_router`) already created.

```powershell
npm install
Copy-Item backend\.env.example backend\.env
```

`backend/.env.example` is for local development; `backend/.env.production.example` and `frontend/web/.env.production.example` show a live setup. Fill in `backend/.env`:

- **Database:** `DATABASE_URL` (API login) and `MIGRATION_DATABASE_URL` (owner role, used only by migrations).
- **Secrets:** JWT secrets, `QR_SIGNING_SECRET`, `SECRETS_ENCRYPTION_KEYS` and `STORAGE_SIGNING_SECRET`.
- **Storage:** `STORAGE_DRIVER=disk` for development.
- **Razorpay keys:** only if you want online payments.
- **Addresses:** `INSTITUTE_PORTAL_URL` is the web app (http://localhost:5181 locally). Keep `INSTITUTE_SITE_MODE=path` locally.

Create the tables and the starting data:

```powershell
npm run migrate
```

```powershell
npm run seed
```

The seed creates the plans, roles and a fictional operator account. Its email and starting password are in `backend/src/scripts/seed.js`; change them outside development.

## 2. Run

Use two terminals:

```powershell
npm run dev:backend
```

```powershell
npm run dev:web
```

- The API listens on port 4000 (`PORT` in `.env`). The web app forwards `/api/v1` to it; set `API_PROXY_TARGET` if the API runs on another port.
- The web app prints its address when it starts; open `/operator` on it for the operator console. Each portal loads only its own code and shows only its sign-in until you are signed in; unknown addresses go to `/`.
- Sign-in tokens are kept in memory only, so reloading a page signs you out. This is intentional.

---

## 3. The full flow

### A. Operator (platform team)

1. **Sign in** to the operator console. On the first sign-in you set up two-factor login (scan the QR code with an authenticator app).
2. **Plans:** check the subscription plans (student limits, modules). A plan's `features.modules` lists the modules a new institute on it starts with (the seed fills these in for Starter, Growth and Professional).
3. **Onboard an institute** (Institutes → Onboard institute, or the dashboard's quick action): a full page with one question per step and a live preview: Type, Institute, Owner, Plan & modules, Web address, Review. Onboard as many schools and coaching institutes as you like.
   - **Modules** follow the plan. Click **Customise** to switch on more (or fewer) for this institute; you can change them later from **Modules**.
   - **Web address:** made from the name and checked as you type. Addresses the app uses itself (`operator`, `student`, `activate`, …) are refused.
     - Locally: staff sign in at `http://localhost:5181/<web-address>`, students at `…/<web-address>/student`.
     - Live: each institute gets its own subdomain, `https://<web-address>.school.com` (students: `/student`). Set `INSTITUTE_SITE_MODE=subdomain` and `PLATFORM_BASE_DOMAIN=school.com` in the backend, `VITE_SITE_DOMAIN=school.com` in the web build, and point a wildcard DNS record `*.school.com` at the server (details in `backend/.env.production.example`). To try it locally, run the web app with `VITE_SITE_DOMAIN=localhost` and open `http://<web-address>.localhost:5181`.
   - **Institutes list:** click an institute to open its page. **Overview** shows everything about it (details, owner, plan, people, web address and domains, modules, branches, connections, registration QR) with the button that changes each part; **Setup** shows the onboarding steps.
   - The institute is created on the platform's shared database, kept separate per institute by the server. There is no connection string to enter.
   - A dedicated database is no longer offered in the console. It is still supported by the API for the rare institute that needs one (see section 5).
4. **Setup page:** creating an institute opens its setup page (also **Setup** on any institute row). It runs real checks (database reachable, web address answering, modules on), shows the steps in order and marks the one to do next.
   - **Invite the owner:** **Create invitation link** gives a link to copy or share on WhatsApp. The owner opens it, sets a password and lands on the institute's sign-in. No password is ever generated. Making a link asks for your password and authenticator code if you signed in more than a few minutes ago; a new link replaces the old one, and links expire after 72 hours.
   - Email delivery is not connected yet (`sendEmail` only logs), so share the link yourself.
5. **Finish setting up:** from the setup page (or the institute row):
   - **Setup checklist:** see which onboarding steps the institute has finished, and choose which steps are required. The owner's dashboard shows progress against these.
   - **Branches:** every institute starts with a "Main branch". Add campuses, rename them, or deactivate them (the main branch stays active).
   - **Modules:** switch modules on or off. "Coming soon" modules cannot be enabled yet.
   - **Integrations:** choose the WhatsApp, SMS, email and payment (Razorpay) provider and enter its keys.
     - Keys are encrypted and never shown again. Leave a key blank to keep the stored one.
     - Saving asks for your password and an authenticator code, unless you signed in within the last few minutes.
     - Messages and payments start using these settings when those features are built (payments in Phase 6, messaging in Phase 10).
6. **Dashboard:** the start page shows the main numbers and trends:
   - Counts of institutes, branches, students and staff; subscriptions, monthly revenue and pending payments.
   - 12-month charts and status breakdowns. Each chart has a "View as table" option.
   - Database health, and lists of institutes that need attention, owners who have not activated, lapsed subscriptions and recent operator changes.
   - Counts from dedicated databases load in the background; press **Refresh** if some are still being checked.
7. **Ongoing work:** change the plan, record manual payments, view invoices, suspend or reactivate an institute, verify custom domains.

### B. Institute owner (institute portal)

1. **Activate and sign in.** Open `/activate` from the invitation link, set a password, then sign in. If you belong to several institutes, pick one.
2. **Configuration** (side menu group):
   - **Setup checklist:** what is left to do. Steps tick themselves as you finish them; Northstar decides which are required. The dashboard shows a progress banner until the required steps are done.
   - **Institution profile:** contact details, address and logo. Schools also enter affiliation (board and number), recognition number, UDISE code, principal and management. Coaching institutes enter the director. Name and type are changed by Northstar.
   - **Documents & signatures:** upload signatures and stamps and choose which documents each may appear on. Then configure each document (school: marksheet, transfer, bonafide and character certificates; coaching: course completion certificate; both: ID card): number prefix and digits, year and yearly reset, template, logo, footer, signature, stamp and position. A signature in use can't be archived until another is chosen.
3. **Dashboard:** the Overview page adapts to your role, modules and selected branch: key numbers, attendance, admission and fee trends, students by class/course and branch, and lists of recent admissions, waiting requests, overdue fees and recent activity. Each chart has "View as table".
4. **Branches and users:**
   - **Branches:** add each campus or centre. With more than one branch, a **Branch** selector appears in the side menu: "All branches", or one branch to work in. New classes, students and teachers go into the selected branch (the Main branch when "All branches" is selected).
   - **Users & access:** add a principal, branch admin, accountant or admission staff member, and choose their branches (or every branch). They are invited by email and see only their branches. Use **Branches** on a row to change someone's access, including teachers.
5. **Classes & batches:**
   - Create the academic session.
   - School: create standards and sections. Coaching: create courses and batches.
   - Add subjects.
   - School: pick a class teacher for each section (optional).
   - **Timetable** (coaching: batch schedules): add weekly periods with subject, teacher and room. Clashes for the class, the teacher or the room are refused. Scheduling a teacher also assigns them that subject.
   - **Calendar:** add holidays, vacations, exams and events for one branch or all branches. Attendance cannot be marked on a holiday.
   - **Promotion & roll numbers:** assign roll numbers by name or admission date. School: at year end, pick a section and the next session, then promote, detain or graduate each student. The History tab lists every decision.
6. **Teachers:**
   - Add a teacher, who gets an invitation.
   - Grant extra permissions if needed.
   - **Departments & designations** tab: create them, then set a teacher's department and designation (on add or Edit details). Filter the staff list by department.
   - Assign the teacher to a section or batch and subject. The Assign button stays disabled until at least one subject and one section/batch exist.
   - Approve or reject leave requests.
7. **Students:**
   - **Add student** is a guided form: Student, Class (or Course), Contact and parent, then Review. When it is done you can give the student app sign-in (if an email was entered), add another student or open the record. Or use **Import students** (CSV/XLSX template). An import is all or nothing and shows row errors.
   - Upload a photo and documents.
   - Print ID cards for one student or a whole section/batch (layout, logo, signature and footer from the ID card settings).
   - Coaching: open a student and use **Enroll in another batch** for extra batches. The student then appears in that batch's attendance and homework until the enrollment is ended.
8. **Homework:** set homework or an assignment for a section/batch and subject with a deadline, optional maximum marks and attachments. Open it to record what students hand in (with a scanned file), then review: give marks and feedback, or return it for redo. Close it to stop submissions.
   - **Exams & results:** add a grading scale, create an exam for a class or course, add one paper per subject, then **Open marks entry**. Teachers enter marks (or Absent) on their sheets. **Send for review** locks the marks; check the provisional results, then **Publish results**. Print marksheets from the Results tab; **Numbered PDF** downloads marksheets (report cards for coaching) with numbers from the marksheet settings, the same number on every later download. Students check results at `/results?institute=<institute code>` with their student code and date of birth; the code on a marksheet can be verified there too. **Withdraw publication** (with a reason) reopens a published exam for correction.
   - **Online tests:** add questions in the **Question bank** tab. Add a paper as **Online test** with opening and closing times and the time allowed, then **Questions** to pick questions from the bank. Open marks entry; students take the test at `/exam` and their marks fill in automatically. **Attempts** shows who has started or finished. Send for review after the test closes: students who never started are marked absent.
   - **Student app:** open a student who has an email and click **Invite to student app** (also offered right after **Add student**). Copy the invitation link or share it on WhatsApp. **New invitation link** replaces a lost one until the student has set a password.
   - **Certificates:** **New certificate**, choose the type (school: transfer, bonafide, character; coaching: course completion) and the student, fill the details and send it for approval. Whoever approves opens it from **Waiting for approval** and approves (it gets the next number and can be downloaded as PDF) or rejects it with a note. A transfer certificate is refused while fees are due unless a note on the dues is added, and it marks the student as transferred. **Cancel** (with a reason) withdraws a certificate; its number is never reused. Every step and download is in the certificate's history. The verification code on a certificate can be checked at `/results?institute=<institute code>`. Give teachers **Request certificates** to let them draft and send certificates for approval.
9. **Enquiries:** record leads with source, counsellor and next follow-up date. **Due today** and **Overdue** are the reminder lists (also counted on the Overview). Open an enquiry to log each call or visit, mark it lost with a reason, or **Convert to admission**, which creates a pending admission request.
10. **Admissions:** review admission requests, then approve or reject them.
11. **Attendance:** pick the section/batch and date. Everyone starts as present: tap a student card to switch present/absent (or use P / A / L), or **All present** / **All absent**. The counters and bar at the top update as you go; tap a counter to list only those students. The bar at the bottom shows what is not saved yet. Under **Settings**, choose daily or subject-wise attendance; in subject-wise mode pick the subject first.
12. **Fees:**

- **Categories:** add heads such as Tuition, Transport or Exam, then pick one on structures, recurring fees and one-off invoices.
- **Fee structures:** installments for a session; **Generate invoices** applies them to matching active students.
- **Recurring fees:** a monthly, quarterly, half-yearly or yearly charge for a class, course, batch or every active student. **Generate dues for the month** (or the daily `fees:daily` job) bills each student once per period; running it again bills nobody twice.
- Add discounts: for one structure, for one recurring fee, or student-wide. A student-wide percentage also applies to recurring fees; a student-wide fixed amount does not repeat every period.
- Record cash, UPI, bank, cheque or card payments, which produce receipts. Issue refunds.
- **View** an invoice or open a receipt to see it on the institute's letterhead (amount in words, paid/part paid/due stamp, payments and totals). **Print / Save as PDF** prints just the document.
- **Dues & statements:** students with money owed, worst first (filter by class or batch, overdue only). **Statement** shows a student's ledger with a running balance and prints.
- **Summary** adds collections and outstanding per category.
- Online Razorpay orders work when the Razorpay keys are set.

13. **Staff attendance:**

- Settings: save the institute location (**Use my current location** at the entrance), radius, required GPS accuracy, working hours, check-in window, late and half-day rules, photo retention, and the privacy notice.
- **Records** and **Summary:** review check-ins. Open a record to see its history and, with permission, the photos and exact location.
- **Corrections:** approve or reject staff requests. A reason is required.

14. **Settings:** registered details, modules, plan usage and the registration QR.

### C. Teacher (institute portal, works on a phone)

1. Activate the account from the invitation, then sign in.
2. Teachers see only their assigned classes and students, in the branches they work in.
3. **Timetable:** "My timetable" shows the week with today highlighted; the Overview lists today's periods and upcoming calendar events.
4. **Homework:** set homework for the subjects you teach (or any subject of the section you are class teacher of), record submissions and review them. The Overview shows how many are waiting for review.
5. **Exams:** once marks entry is open, **Exams & results** lists the marks sheets for the subjects you teach (or every subject of your class-teacher section). Enter marks or tick Absent and save.
6. **Attendance:** mark attendance for assigned students (or the section you are class teacher of). In subject-wise mode, only for the subjects you teach.
7. **My leave:** request leave and see the decision.
8. **Check in:**
   - Accept the privacy notice once.
   - Tap **Check in**, allow camera and location, take a live photo and confirm. Do the same with **Check out** at the end of the day.
   - The page needs **HTTPS** on a real phone (browsers allow camera and GPS on `localhost` only).
   - The server decides the time, distance, late or half day, and hours worked. You can't check in if you are outside the radius, if your GPS reading isn't accurate enough, or outside the check-in hours.
   - If a time is wrong, use **Request correction**.

### D. Student (student app, `/student`, works on a phone)

1. Open the invitation link from your school or coaching, set a password, then sign in at `/<web-address>/student` with your email (`/student` and the old `/exam` link open the same app for any institute).
2. **Home:** today's periods, open tests, fees due and the latest notifications. The bell shows how many are unread.
3. **Homework:** hand in your answer before the deadline, then attach photos or PDFs. See marks and feedback once checked; work returned for redo can be handed in again.
4. **Tests:**
   - **Start** begins the timer. The clock is the server's, and the test ends at the deadline even if the page is closed.
   - Every answer is saved as you pick it. **Submit** when done.
   - **Results** shows published results. **Download marksheet** gives the numbered PDF.
5. **Practice** (if the institute has AI questions): upload your notes as a PDF to get a quick quiz. Practice scores are not marks.
6. **Fees:**
   - Invoices, payments, receipts and the full statement.
   - **Pay** opens Razorpay when online payment is set up.
7. **More:**
   - Timetable, attendance by month, the calendar and holidays.
   - The notice board.
   - Certificates and your ID card as PDFs.
   - Your profile.

### E. Notices and AI questions (staff)

- **Notice board:**
  - Staff who manage notifications or academics post to every student, a branch, or a class, section, course or batch.
  - Teachers with **Send class announcements** post only to classes they teach.
  - Notices can be scheduled, pinned, given an end date, and archived.
- **Exams & results → AI drafts** (when the operator has enabled AI questions):
  1. Upload a chapter PDF.
  2. Read the drafted questions.
  3. Save the ones you want to the question bank.
  - This needs `ANTHROPIC_API_KEY` in `backend/.env`.
  - Monthly and daily limits are set by `AI_BANK_MONTHLY_LIMIT` and `AI_PRACTICE_DAILY_LIMIT`.

---

## 4. Background jobs

Run these on a schedule (for example, Windows Task Scheduler or cron):

| Command (in `backend`)                 | When                        | What it does                                                         |
| -------------------------------------- | --------------------------- | -------------------------------------------------------------------- |
| `npm run outbox:dispatch`              | every minute                | Sends queued invitations and notices                                 |
| `npm run imports:process`              | every minute                | Finishes student imports left over after a restart                   |
| `npm run billing:lifecycle`            | daily                       | Subscription renewals, grace periods, expiry                         |
| `npm run staff-attendance:retention`   | daily                       | Deletes staff selfies and exact locations after the retention period |
| `npm run fees:daily`                   | daily                       | Bills the current period of recurring fees, then adds late fees      |
| `npm run exams:finalize`               | every 5 minutes             | Grades online-test attempts whose time ran out without a submit      |
| `npm run provisioning:reconcile`       | hourly                      | Retries or repairs unfinished institute setups                       |
| `npm run maintenance:audit-partitions` | monthly (owner credentials) | Creates audit-log partitions ahead of time                           |

## 5. Dedicated database for one institute (manual)

The application never creates databases. As an administrator:

1. Create the database with its own owner role, and grant `CONNECT` to `edu_api`.
2. Run the institute-side migrations on it. Set the URL in this shell only:

```powershell
$env:DEDICATED_MIGRATION_DATABASE_URL = '<owner url>'; npm run migrate:dedicated --workspace=backend; Remove-Item Env:DEDICATED_MIGRATION_DATABASE_URL
```

3. Verify the database (`POST /api/v1/operator/database-connections/verify`), then create the institute with `POST /api/v1/operator/institutes`, `databaseMode: "DEDICATED"` and the returned `verificationToken`. After that the institute's **Database** panel in the console re-verifies, rotates and retries provisioning.

Migrations only ever go forward. Never edit a migration file that has already been applied.

## 6. Checks

```powershell
npm run lint
```

```powershell
npm run format:check
```

```powershell
npm run test:backend
```

The tests use the databases in `backend/.env.test` and run the main suites in both shared and dedicated mode.
