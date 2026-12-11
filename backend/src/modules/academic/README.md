# Academic Module

## Purpose

Academic structure for both institute modes: school (sessions, standards, sections) and coaching (courses, batches), plus subjects.

## Exports for other modules

- `assertLiveReferences(instituteId, refs)` - rejects ids that are archived or from another institute.
- `describeGroup(instituteId, { sectionId | batchId })` - label for a section or batch.
- `describeSection(instituteId, sectionId)` - section with its class (used by promotion).
- `describeTeachingSlot(instituteId, subjectId, group)` - checks a subject fits a section or batch (used by the timetable).

## Notes

- Generic CRUD on `BaseRepository` with soft delete and optimistic locking (`version`).
- Every table carries `institute_id`, composite FKs and FORCE RLS (`edu.apply_tenant_rls`).
- A section may have one **class teacher** (`sections.class_teacher_id`); a teacher is class teacher of at most one section. The class teacher sees that section like an allocated one.
