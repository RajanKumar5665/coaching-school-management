# Branch Module

## Purpose

An institute (organisation) runs one or more branches (campuses or centres). Every institute gets an active default branch ("Main branch", code `MAIN`) when it is provisioned. Staff work only in the branches they are given.

## Files

- `branch.repository.js`: branches and `member_branch_access` (tenant store: main for SHARED, the institute's own database for DEDICATED).
- `branch.service.js`: per-request branch resolution (`resolveBranchAccess`), branch CRUD for the portal and the vendor console.
- `branch.validation.js`: Joi schemas.

## API

Institute portal (`/api/v1/institute`, optional `X-Branch-Id` header):

| Method | Path                  | Who                                                     |
| ------ | --------------------- | ------------------------------------------------------- |
| GET    | `/branches`           | any member: the branches they can access                |
| POST   | `/branches`           | `institute:manage_branches` + every-branch access       |
| PATCH  | `/branches/:branchId` | `institute:manage_branches` (status needs every branch) |

Vendor console (`/api/v1/operator/institutes/:id`): `GET /branches`, `POST /branches`, `PATCH /branches/:branchId`.

Body: `code` (2-20, A-Z 0-9 -), `name`, `branchType` (SCHOOL | COACHING), optional `address`, `phone`, `email`; updates need `version`.

## Rules

- The database enforces the scope: a RESTRICTIVE policy on each branch-owned table reads `app.branch_scope`, set per transaction from the member's access (see ARCHITECTURE.md, "Request execution").
- `X-Branch-Id` must be an accessible branch (else 403 `BRANCH_ACCESS_DENIED`). Without it, a member sees all their branches and new standalone records go to the default branch (or their first branch).
- Members with `institute:access_all_branches` (owners, or staff given "every branch") see every branch, including inactive ones; others see only their active branches.
- The default branch cannot be deactivated. An inactive branch takes no new records.
- Users & access (`/users`, in `user/staff-user.service.js`) grants branch access; a teacher created in a branch is given access to it.
