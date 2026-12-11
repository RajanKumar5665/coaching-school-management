# Dashboard Module

## Purpose

Role-adaptive institute dashboard. Each block is computed only when the caller holds its permission and the module is enabled; unauthorised blocks are omitted from the response, never sent as zero.

## Blocks

- **Counts:** students, teachers, admissions (pending requests plus open enquiries and follow-ups due today or overdue), attendance today, staff checked in today, fees this month.
- **Setup** (`institute:manage_profile`): required checklist steps done and the ones still pending.
- **Trends:** admissions (12 months), attendance rate (14 days), fee collection (6 months).
- **Distributions:** students by class or course, attendance by class or batch today, and students by branch (only with "All branches" selected and more than one branch).
- **Work lists:** recent admissions, admission requests waiting, overdue invoices, recent activity (`institute:manage_users`).
- **Academic planning:** events in the next 30 days (every member) and, for teachers, today's periods.
- **Homework:** open homework, deadlines this week and submissions waiting for review (a teacher's own homework; all homework for academic managers).

Lists and counts follow the selected branch. The portal titles the page by role (Super Admin, Principal, branch, finance or admissions dashboard).

## Dependencies

Count functions exported by the student, teacher, admission, attendance and fee services, and the setup checklist from the institution module (no repository access across modules). Trend and list queries are in `dashboard.repository.js`.
