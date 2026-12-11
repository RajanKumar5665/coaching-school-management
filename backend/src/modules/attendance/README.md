# Attendance Module (students)

## Purpose

Student attendance per section or batch, rosters, monthly SQL-aggregated reports and correction requests. Kept separate from staff GPS attendance (Phase 3A).

The mode is set per institute (`/attendance/settings`, `institute:manage_students`): DAILY (default, one mark per student, day and class) or SUBJECT (one mark per student, day, class and subject). A mark is unique per slot (`student_attendance_slot_key`), so a coaching student in two batches is marked in each. Switching mode keeps earlier marks as they were taken.

## Rules

- No future dates. Teachers mark today only, for allocated groups; owners may mark past days.
- Daily mode refuses a subject; subject-wise mode needs a subject of the class or batch, and a teacher marks only subjects they teach there (or any subject of the section they are class teacher of). `/attendance/subjects` lists what the caller may pick.
- Rosters include students enrolled in the batch as an extra batch.
- No marking on a holiday or vacation of the group's branch (calendar module, `409 HOLIDAY`).
- Corrections: one open request per record; approval updates the record in the same transaction.
