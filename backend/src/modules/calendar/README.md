# Calendar Module

## Purpose

Academic calendar: holidays, vacations, exams, events, meetings and other dates (`edu.calendar_events`, migration `0011`). An event belongs to one branch or to the whole institute (`branch_id` NULL). Part of the `timetable` module.

## Rules

- Every member can read the events of the branches they see plus the institute-wide ones. `academics:manage` adds, edits (with `version`) and archives (soft delete).
- Only members with access to all branches may create or change an institute-wide event; a database policy enforces this as well.
- A range listing covers at most 400 days; one event lasts at most 366 days.
- **Holidays and vacations close the day:** student attendance cannot be marked for a section or batch on a closed day of its branch (`409 HOLIDAY`). With the `timetable` module disabled, holidays do not block attendance (nobody could see or remove them).

## Exports for other modules

- `assertSchoolDay(ctx, date, group)` - used by attendance.
- `listUpcomingEvents(ctx, days)` - used by the dashboard.
