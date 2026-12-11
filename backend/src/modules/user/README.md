# User Module

## Purpose

Manages global user identities (`edu.users`) and lists a user's institute memberships without leaking `passwordHash`.

## Dependencies

- `src/database/base-repository.js`
- `src/database/transaction.js`

## Staff users (`staff-user.service.js`)

Users & access in the portal, `institute:manage_users` (owners):

| Method | Path                      | Body                                                                     |
| ------ | ------------------------- | ------------------------------------------------------------------------ |
| GET    | `/users`                  | staff with role and branches                                             |
| POST   | `/users`                  | `fullName`, `email` or `phone`, `roleCode`, `branchIds` or `allBranches` |
| PUT    | `/users/:memberId/access` | `branchIds`, optional `allBranches`                                      |
| POST   | `/users/:memberId/status` | `status` (ACTIVE / INACTIVE; not teachers)                               |

Roles: PRINCIPAL, BRANCH_ADMIN, ACCOUNTANT, ADMISSION_STAFF (teachers are added from the Teachers page). Creation is staged like teachers (central membership, then tenant mirror and branch access, then the invitation; the membership is removed if the tenant step fails). Nobody can grant every-branch access, a branch, or a role permission they do not hold themselves; the owner and your own account cannot be changed here. On a DEDICATED database the role catalogue is synced before the member is mirrored.

## Notes

- `findForAuthByEmail` and `findForAuthByPhone` are restricted to `auth.service.js` sign-in paths.
