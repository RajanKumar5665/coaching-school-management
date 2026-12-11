# Timetable Module

## Purpose

Weekly periods for a school section (timetable) or a coaching batch (batch schedule): day, start and end time, subject, teacher and room. Stored in `edu.timetable_entries` (migration `0011`), branch-scoped through the section or batch. Needs the `academics` and `timetable` modules.

## Rules

- The subject must belong to the section's class or the batch's course, or to neither (a shared subject). Inactive teachers cannot be scheduled.
- Clashes are refused with `409 SCHEDULE_CONFLICT`: the same section/batch, the same teacher, or the same room in the same branch at overlapping times on the same day. The check runs under an advisory lock and across all branches, so a teacher cannot be double-booked in another branch either.
- Scheduling a teacher also gives them that subject in that class (`teacher.ensureAllocation`), so they can take attendance for it.
- Edits and deletes need the current `version`.
- `academics:manage` edits. Other staff see only the classes they may take attendance for; a teacher also gets "my timetable" (`GET /timetable/mine`).

## Exports for other modules

- `listMyPeriodsToday(ctx)` - used by the dashboard.
- `isoWeekday(date)`, `DAY_NAMES`.
