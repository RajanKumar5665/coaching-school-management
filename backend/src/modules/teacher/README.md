# Teacher Module

## Purpose

Teacher accounts (an `institute_members` row with the TEACHER role plus a `teachers` profile), permission grants, subject allocations, leave requests and salary records.

Departments and designations (`staff-catalog.*`, `/teachers/departments`, `/teachers/designations`, `institute:manage_teachers`) are institute-wide lists with unique names. A teacher may have one of each; a designation tied to a department is only accepted with that department. Entries still used by teachers (or, for departments, by designations) cannot be removed. Other staff (accountants, receptionists) have no employee profile yet, so they are not placed in departments.

## Exports for other modules

- `resolveClassScope(ctx)` - full scope for holders of `institute:manage_students`, otherwise the allocated section/batch ids.
- `assertGroupInScope(scope, group)` - throws `OUT_OF_SCOPE`.

## Dependencies

`user` (identity and membership), `subscription` (teacher plan limit), `academic` (reference checks), `audit`, `integrations/email`.
