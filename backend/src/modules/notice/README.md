# Notice Module

## Purpose

The notice board (Phase 9). Staff post notices to students; students read them in the student app and in their notification list. Notices are stored in `edu.notices` (tenant migration `0018`) and need the `notifications` module. Staff use `/api/v1/institute/notices`; students use `GET /api/v1/student/notices`.

## Audience

A notice goes to one of these:

- **Every student** (`ALL`): either the whole institute (branch empty, needs `institute:access_all_branches`) or one branch.
- **A class** (`STANDARD`) or **one section** (`SECTION`) in a school.
- **A course** (`COURSE`) or **one batch** (`BATCH`) in a coaching institute.

The branch of a class, section, course or batch notice is taken from its target. The audience never changes; to send to someone else, archive the notice and post it again.

## Who may post

| Who                                                              | What they can do                                                                                                                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `institute:manage_notifications` or `institute:manage_academics` | Any audience, within their branches. Can edit and archive any notice.                                                                                              |
| Teacher with `academic:send_class_announcements`                 | Only a section or batch they teach (subject allocation) or their class-teacher section, otherwise `403 OUT_OF_SCOPE`. Can edit and archive only their own notices. |

## Rules

- **Publish time:** now, or scheduled up to 60 days ahead. Students see a notice only from that time.
- **Show until:** optional (`expiresOn`). The notice disappears after that day (India time).
- **Pinned:** pinned notices are shown first.
- **Edits:** title, message, pinned and show-until can change. Every change is versioned (`409 STALE_RESOURCE`) and audited (`NOTICE_POSTED`, `NOTICE_UPDATED`, `NOTICE_ARCHIVED`).
- **Database guards (`edu.notices_guard`, `ED001`):** audience, target, branch and author cannot change, and an archived notice is frozen.
