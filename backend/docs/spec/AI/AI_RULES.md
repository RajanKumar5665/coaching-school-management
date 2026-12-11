# Education SaaS — AI Engineering Rules v2.2

Binding for human developers and AI agents. Adapted from the supplied PERN engineering rules, not the unprovided Education repository originals. Read `../PRD.md`, `../SRS.md`, `ARCHITECTURE.md` and `../IMPLEMENTATION_PLAN.md` before changing code. Architecture governs database routing, SRS governs behavior, PRD governs scope, and implementation plan governs sequence. Security invariants cannot be relaxed by another document. Record conflicts and obtain approval for material product or technology changes.

## Mandatory project overrides
- JavaScript ESM, Express, pg, handwritten checksummed SQL, Joi, JWT, Pino. No TypeScript, ORM, Zod, CommonJS or alternative framework without approval. React/Vite portals, Next.js website engine, Expo mobile.
- SHARED uses existing main physical database (platform and edu schemas); DEDICATED is manually created and migrated by Operator, then attached by write-only connection URL. No runtime DDL or automatic migrations. See ARCHITECTURE.md.
- All tenant data uses institute_id, composite foreign keys, explicit filtering and FORCE RLS in both modes. One transaction client; transaction-local context via bound set_config; no pool queries inside a transaction. No fallback or implicit database reassignment.
- Money is integer paise, BIGINT in PostgreSQL; parse safely, never globally coerce int8 to Number; use decimal strings for JSON values outside safe integer range. Database assigns student/invoice/receipt codes. Ledger corrections use compensating entries, not edits.
- Validate all inputs, bound strings/numbers/arrays, explicit optional fields, UUIDs, body cap 100kb, pagination max 100. Do not trim passwords or opaque secrets. Apply coarse IP rate limit before parsing and validated account limit after Joi. Do not pass mass-assignment fields to services.
- Each endpoint requires docs/api/<module>.md with URL, audience, permissions, entitlements, validation, request/response examples, errors and tests. Append actual results to backend/docs/build-record.md. Run real PostgreSQL tests in both modes. Do not claim success before COMMIT or report unrun tests as passed.
- No production credentials or real student data in fixtures, logs, prompts, or source. No fake APIs, duplicate modules or bypasses. Preserve existing code when compatible.

# Objective

This document defines the engineering standards for all backend projects.

Every developer and AI assistant must follow these rules while creating, modifying, reviewing, or refactoring backend code.

The objective is to ensure:

- Consistent project architecture
- Maintainable code
- Reusable components
- Scalable applications
- Standardized AI-generated code
- Easy onboarding for new developers

---

# Technology Stack

Primary Stack

- Node.js
- Express.js
- PostgreSQL
- `pg` (node-postgres) with hand-written SQL migrations
- Joi
- JWT

Optional

- Redis
- BullMQ
- Socket.IO
- Firebase
- Cloud Storage
- Docker

---

# Module System (Mandatory)

The project uses **ES Modules (ESM)** only.

CommonJS is not allowed anywhere in the codebase.

## Package Configuration

package.json must contain

```json
{
  "type": "module"
}
```

## Always Use

```js
import express from 'express';
import { createUser } from './user.service.js';

export const createUser = async (payload) => {};
export default router;
```

## Never Use

```js
const express = require('express');
module.exports = router;
exports.createUser = createUser;
```

## Import Rules

- Every relative import must include the `.js` file extension
  - Correct: `import { logger } from '../shared/logger/logger.js'`
  - Wrong: `import { logger } from '../shared/logger/logger'`
- Directory imports are not resolved automatically
  - Always import the exact file, never the folder
  - Wrong: `import routes from './routes'`
  - Correct: `import routes from './routes/index.js'`
- JSON must be imported with an import attribute or read via `fs`
  - `import pkg from '../package.json' with { type: 'json' }`
- Use `import()` only for lazy loading or conditional loading

## Export Rules

- Prefer named exports
- Use default export only for a single primary entity
  - Example: an Express router or the Express app
- Never mix a large number of named exports with a default export in the same file
- Never use `export = `, `module.exports`, or `exports.x`

## Node Globals Not Available in ESM

`require`, `module`, `exports`, `__dirname`, and `__filename` do not exist.

Replacements

```js
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
```

Prefer `import.meta.url` and `import.meta.dirname` directly instead of recreating CommonJS globals.

## Node Built-in Modules

Always use the `node:` protocol.

```js
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
```

## Import Order

Imports must be grouped in this order, separated by a blank line.

1. Node built-in modules (`node:*`)
2. Third-party packages
3. Config
4. Shared code
5. Modules / Integrations
6. Relative imports

```js
import path from 'node:path';

import express from 'express';

import { env } from '../../config/env.js';
import { logger } from '../../shared/logger/logger.js';
import { userService } from '../../modules/user/user.service.js';
import { helper } from './user.helper.js';
```

## Top Level Await

Top level `await` is allowed, but only inside

- `server.js`
- `src/database/*`
- `src/scripts/*`

Never use top level await inside controllers, services, models, or helpers.

## Circular Imports

ESM hoists imports, so circular dependencies fail differently than in CommonJS.

- Never create circular imports between modules
- Extract shared code into `shared/` or `<module>.constants.js`
- Never use a lazy `require()` to break a cycle

---

# 1. Architecture Rules

Every project must follow the standard layered architecture.

Request Flow

Client
↓

Route
↓

Middleware
↓

Validation
↓

Controller
↓

Service
↓

Repository / Integration
↓

PostgreSQL / Third Party API
↓

Controller
↓

Standard API Response
↓

Client

Never break this architecture.

---

# 2. Layer Responsibilities

## Routes

Routes are responsible for

- Defining endpoints
- Applying middleware
- Applying validation
- Calling controllers

Routes must never

- Access database
- Contain business logic
- Return custom responses

---

## Controllers

Controllers are responsible for

- Reading request body
- Reading request params
- Reading query parameters
- Reading authenticated user
- Calling services
- Returning standardized responses

Controllers must never

- Query the database
- Write business logic
- Access Redis directly
- Call third-party APIs directly
- Send Email
- Send SMS
- Generate OTP
- Generate Tokens
- Perform calculations

Controllers should remain lightweight.

Recommended size

Maximum 30 lines per function.

---

## Services

Services contain all business logic.

Services may

- Access Repositories
- Open a transaction with `withTransaction`
- Access Redis
- Call Integrations
- Use Helpers
- Throw Custom Errors

A service is the only layer allowed to open a transaction, and the only entry
point another module may call.

Services must never

- Return Express Response
- Use req or res
- Render views

---

## Repositories

> This layer replaces **Models** from the MERN edition. There is no `.model.js`
> file in a PERN module — there is a `.repository.js`.

Repositories should contain only

- The table name and its column map
- SQL
- Row ↔ entity mapping
- Generic data access inherited from `BaseRepository`

Repositories must never contain

- Business Logic
- API Logic
- Email Logic
- Payment Logic
- Transaction boundaries (a service owns those)

Table structure itself lives in a migration, never in JavaScript.

```js
class UserRepository extends BaseRepository {
  constructor() {
    super({ table: 'users', mapper, tenantScoped: true, softDelete: true, versioned: true });
  }
}

export const userRepository = new UserRepository();
```

---

## Integrations

All external services must be isolated.

Examples

- Payment Gateway
- Email Provider
- SMS Provider
- Push Notification Provider
- Cloud Storage
- Authentication Provider
- AI Provider
- External REST APIs

Never call external APIs directly from Controllers.

### Provider delivery

A provider accepting a request does not prove delivery. Normalize recipients in provider drivers, use approved message templates, and track delivery callbacks.

---

# 2.1 Layer Dependency Rules

Imports may only point in one direction.

```
api  ->  modules  ->  shared  ->  config
                 \->  integrations
```

Allowed

- `api` may import from `modules` and `shared`
- `modules` may import from `shared`, `config`, `integrations`
- a module may import another module's **service, helper, or constants**
- `shared` may import from `config` and from other `shared` files

Never

- `shared` must never import from `modules`
  - Shared code has to work for every module. If a shared helper needs
    module-specific knowledge, take it as an argument.
  - Example: `shared/middlewares/authenticate.middleware.js` exports a factory
    and each auth module supplies its own `loadActor`, then exports the
    ready-made guard from `<module>.middleware.js`.
- `config` must never import from `modules` or `shared`
- a module must never import another module's **repository**
  - Go through that module's service, so its rules always apply.
- Never create a circular import between two modules.

Cross-module reads go through services

```js
// Correct - the organization module's rules still apply
import { getOrganizationById } from '../organization/organization.service.js';

// Wrong - bypasses every rule the owning module enforces
import { organizationRepository } from '../organization/organization.repository.js';
```

The one exception is `auth` and `platform-auth`, which read `user` and
`platform-user` repositories directly for the sign-in path. They need the
password hash, which no service may return.

---

# 3. Validation Rules

Use Joi for all request validation.

Validate

- Request Body
- Route Parameters
- Query Parameters
- Headers (when required)
- **The environment at boot.** The process refuses to start on a bad or missing
  variable — it does not warn and continue.

Every schema, without exception

- **`stripUnknown: true`** — unknown keys are removed, never passed through. This
  is what stops mass assignment: a payload carrying `tenantId`, `status`,
  `amountPaise` or `isAdmin` must not reach a repository.
- **`abortEarly: false`** — report every failing field at once.
- **`convert: true`**, and validation **replaces** the request segment, so
  `req.query.page` is a number and downstream code never re-parses.
- **Every string has a `max()`.** There is no such thing as "just text"; an
  unbounded string is a storage and memory attack.
- **Every number has `min()`, `max()`, and `integer()` where it is one.**
  `Number.MAX_SAFE_INTEGER` in an amount field is a request someone will send.
- **Every array has `max()`** and an item schema.
- **Every id is validated as a UUID** before it reaches PostgreSQL.
- **Explicit `.required()`, `.optional()` or `.default()` on every key** — never implicitly optional.
- **`.trim()` on ordinary text strings, never passwords or opaque tokens**; `.lowercase()` on emails, codes and slugs;
  `.uppercase()` on PAN, GSTIN and institute codes.
- **Never read the tenant from the body.** It comes from the resolved host or the
  token.

Also

- **Body size is capped before Joi runs** (`express.json({ limit: '100kb' })`).
  Uploads go through multer with their own size and sniffed-MIME checks, never
  through the JSON parser.
- **`limit` on a list query is capped at 100.** A client asking for 10 000 rows
  gets a validation error, not a table scan.
- **A sort column from the client is honoured only if it is in the module's
  `sortable` whitelist.** Identifiers are never bound parameters.
- **On auth routes, validation runs BEFORE the account-keyed rate limiter** — the bucket key
  comes out of the body, and an unvalidated body is an attacker-chosen bucket.
- **Joi must match the database's CHECK constraints exactly.** A value Joi
  accepts and the database refuses is a 500 the user cannot act on.

Never trust frontend input. Validating a UUID in Joi is what stops a malformed
identifier reaching PostgreSQL and returning SQLSTATE `22P02` — the PERN
equivalent of a Mongoose `CastError`.

---

# 4. API Response Standard

Every API must return a common response format.

Success

```json
{
  "success": true,
  "message": "",
  "data": {}
}
```

Failure

```json
{
  "success": false,
  "message": "",
  "error": {}
}
```

Never create inconsistent response structures.

---

# 5. Error Handling

Use centralized error handling.

Always

- Throw AppError
- Use proper HTTP status codes
- Return meaningful error messages
- Return a stable `error.code` the frontend can branch on
- Let `toAppError` translate a driver error — never inspect a SQLSTATE in a service

Never

- Return stack traces
- Swallow exceptions
- Ignore rejected promises
- Describe an unexpected error to the client

`isOperational` is the line: an error we predicted and worded is reported
verbatim; anything else is logged in full and answered with a generic message.

---

# 6. Logging Rules

Never use

console.log()

Always use Logger.

Log

- Errors
- Warnings
- Important Events
- External API Failures

Avoid logging

- Passwords
- JWT Tokens
- OTPs
- Secrets
- API Keys
- Sensitive Personal Information

---

# 7. Database Rules

Use PostgreSQL properly. SQL is written by hand and reviewed like any other code.

## Always

- **Parameterise every value.** `$1`, `$2`, … via `query()`. Interpolating a
  value into SQL is forbidden without exception.
- **Whitelist every identifier.** A sort column from the client is honoured only
  if it appears in the module's `sortable` map.
- **Scope every tenant query by `institute_id`,** passed as a required
  argument, never as an optional filter key.
- **Index what you filter and sort by,** leading with `institute_id`.
- **Use a partial index** where the condition is always present:
  `WHERE deleted_at IS NULL`.
- **Paginate every list.** `BaseRepository.paginate` returns the page and the
  total in one round trip using `COUNT(*) OVER ()`.
- Enforce business rules on the server, omit unauthorized fields, count in the database, and keep pagination contracts consistent.
- **Use a transaction** whenever two or more writes must succeed together.
- **Batch a related read** — `findRolesForUsers(ids)`, not one query per row.
- **Let the database enforce invariants**: `NOT NULL`, `CHECK`, foreign keys,
  enum types, unique indexes. Application validation is the first line, not the
  only one.
- **Put table structure in a migration,** never in JavaScript.

## Never

- Build SQL by string concatenation with user input
- Run a query inside a loop (the N+1 the rules warn about)
- `SELECT *` across a join where column names collide
- Edit a migration that has already been applied — its checksum is recorded and
  the next run fails loudly
- Parse `numeric` into a JavaScript float — read it as a string; money loses
  precision otherwise
- Hold a transaction open across an HTTP call to a third party

## Types

| PostgreSQL | Use for |
| --- | --- |
| `UUID` | Every primary key and foreign key |
| `CITEXT` | Email, slug — case-insensitive by nature |
| `TEXT` | All strings. `VARCHAR(n)` buys nothing in PostgreSQL |
| `TIMESTAMPTZ` | Every instant. Never `TIMESTAMP` |
| `DATE` | A calendar date with no instant attached |
| `BIGINT` | Money in integer paise; safely serialize large values. Never `FLOAT` or `REAL` |
| enum type | A fixed, slow-changing set of values |
| `JSONB` | Only where the shape is genuinely unknown |
| `INET` | IP addresses |

## Soft delete

Editorial and user-owned tables carry `deleted_at`; reads exclude deleted rows.
Logs are hard deleted — by dropping a partition, not by `DELETE`.

## Optimistic locking

Versioned tables carry `version`. A client echoes the version it read; a write
whose version no longer matches fails with `STALE_RESOURCE` instead of silently
overwriting a concurrent edit.

---

# 8. Redis Rules

Redis should only be used for

- Cache
- OTP
- Session
- Rate Limiting
- Temporary Data
- Queue Support

Never store permanent business data inside Redis.

---

# 9. Security Rules

**The golden rule.** A browser app cannot keep secrets or enforce trust. Every
client control is UX or defence in depth. **The server is the only security
boundary** — and here the server includes the database.

Always

- Hash passwords with bcrypt
- Validate JWT, including the `aud` claim that separates the two portals
- Validate every UUID before it reaches the database
- Parameterise every SQL value
- Store only a SHA-256 digest of a refresh or reset token, never the token
- Rotate a refresh token on every use, and revoke the family on replay
- Enable Helmet
- Enable Rate Limiting, tighter on credential endpoints
- Configure CORS against an allowlist
- Store secrets in environment variables
- Scope every tenant query by `institute_id`

Never

- Trust frontend input
- Interpolate user input into SQL
- Return a password hash, token digest or lockout counter to a client — declare
  them `hidden` in the mapper
- Read `institute_id` from a request body
- Store secrets in source code
- Expose internal errors
- Log sensitive data

## Account enumeration

A sign-in for an unknown account still runs a password comparison against a
dummy hash, so response timing does not reveal whether the address is
registered. `forgot-password` always answers the same way.

## Claim before you compare

Any "check a code" path — OTP, password reset — **claims the
attempt before comparing**, in one conditional statement:

```sql
UPDATE otp_challenges
   SET attempts = attempts + 1
 WHERE id = $1 AND attempts < 5 AND expires_at > now()
RETURNING code_hash;
```

**Zero rows = locked out or expired.** The comparison happens only on a row that
came back. Never read the record, compare in JS, then write the counter — two
requests race straight through that gap.

## Input sanitisation

- **Plain text** is stored after trim + max length, and **escaped at render** —
  never at store. Escaping at store corrupts the data and double-escapes on edit.
- **Rich text typed by staff** is sanitised **on the server at save**, against an
  allowlist of tags and attributes. No `<script>`, no `on*` handlers, no
  `javascript:` or `data:` URLs, no `<iframe>` beyond the one configured embed host.
- **Stored URLs** are `https:` only, and rendered with `rel="noopener noreferrer"`.
- **Uploads**: extension *and* sniffed MIME on the allowlist, size capped per
  type, filename **regenerated** (never the client's), images re-encoded to strip
  EXIF.
- **Strip CR/LF** from anything interpolated into a filename, a header or a log
  line. Header and log injection are real.
- Sanitisation is **not** a substitute for parameterised SQL. Values are always
  bound; identifiers are always whitelisted.

## Database errors never reach a client

PostgreSQL error text names tables, constraints and values. The error middleware
maps SQLSTATE to a stable `error.code` in **one table**; return a documented domain error, never a constraint name.

---

# 10. Helper Rules

Helpers should contain only reusable utility functions.

Examples

- generateUniqueId()
- generateToken()
- formatDate()
- formatCurrency()
- calculateDuration()
- sanitizeInput()
- maskSensitiveData()

Helpers must never

- Access database
- Call third-party APIs
- Contain business logic

---

# 11. Constants Rules

Never hardcode reusable values.

Move reusable values into constants.

Examples

- Roles
- Status
- Permissions
- Error Messages
- Currency
- Time Units
- Regular Expressions
- Error Codes

---

# 12. Naming Convention

## Module Naming

Every business feature should be treated as a module.

Pattern

<module>

Examples

user

product

order

invoice

notification

profile

auth

---

## File Naming

Use

<module>.route.js

<module>.controller.js

<module>.service.js

<module>.repository.js

<module>.validation.js

<module>.helper.js

<module>.constants.js

README.md

---

## Folder Naming

modules/

    <module>/

        <module>.service.js

        <module>.repository.js

        <module>.validation.js

        <module>.helper.js

        <module>.constants.js

        README.md

---

## Variable Naming

Use camelCase.

Patterns

<entity>Id

<entity>Name

<entity>Status

<entity>Type

<entity>Amount

Examples

userId

productName

paymentStatus

invoiceAmount

---

## Function Naming

Patterns

create<Entity>()

update<Entity>()

delete<Entity>()

get<Entity>()

list<Entities>()

validate<Entity>()

Examples

createUser()

updateProfile()

deleteOrder()

getInvoice()

listProducts()

---

## Constants

Use UPPER_SNAKE_CASE.

Examples

DEFAULT_PAGE_SIZE

MAX_LOGIN_ATTEMPTS

USER_ROLE

JWT_SECRET

---

## Environment Variables

Use

UPPER_SNAKE_CASE

Examples

PORT

MAIN_DATABASE_URL

JWT_ACCESS_SECRET

JWT_REFRESH_SECRET

REDIS_URL

API_KEY

---

# 13. Async Rules

Always use

async / await

Never mix

Promise.then()

with

async / await

Handle all exceptions properly.

---

# 14. Code Style

Always

- Use ES Modules (import / export)
- Use const whenever possible
- Use let only when reassignment is required
- Never use var
- Never use require() or module.exports
- Prefer Early Return
- Keep functions focused on one responsibility
- Avoid deep nesting
- Write self-explanatory code
- Reuse existing code

---

# 15. Module Structure

Every business module must follow

modules/

    <module>/

        <module>.service.js

        <module>.repository.js

        <module>.validation.js

        <module>.helper.js

        <module>.constants.js

        README.md

Keep all feature-related files together.

Do not spread a single feature across multiple folders.

---

# 16. API Versioning

Controllers and Routes are version-specific.

Business logic should remain shared whenever possible.

Pattern

/api/v1/<module>

/api/v2/<module>

Only create a new Service if business logic changes.

If only request or response changes, create a new Controller while reusing the same Service.

---

# 17. Documentation Rules

Every module must contain

README.md

Document

- Purpose
- API Endpoints
- Request Flow
- Dependencies
- Notes

---

# 18. Performance Guidelines

Always

- Read the plan with `EXPLAIN ANALYZE` before adding an index
- Lead a composite index with `institute_id`
- Minimize API response size
- Reuse cached data
- Paginate large datasets
- Batch related reads into one query keyed by id
- Avoid blocking operations

Avoid

- N+1 queries — the single most common mistake in this layer
- A query inside a loop
- `SELECT *` when a list needs four columns
- Unnecessary loops
- Duplicate calculations

---

# 19. AI Code Generation Rules

Before generating code, AI must

- Read project architecture
- Use ES Modules (import / export) in every generated file
- Include the `.js` extension in every relative import
- Follow folder structure
- Follow naming conventions
- Reuse existing modules
- Avoid duplicate code
- Keep controllers lightweight
- Put business logic inside services
- Add validation
- Add error handling
- Use logger
- Use constants
- Generate readable code
- Follow existing project patterns

AI should always prefer modifying existing code over creating duplicate implementations.

---

# 20. AI Must Never

AI must never

- Use require()
- Use module.exports or exports.x
- Use __dirname or __filename without an ESM replacement
- Omit the .js extension in a relative import
- Import a folder instead of a file
- Mix CommonJS and ESM in the same project
- Write business logic inside controllers
- Access the database from controllers
- Access Redis from controllers
- Create a `<module>.model.js` — this is a PERN project; it is `.repository.js`
- Interpolate a value into SQL instead of binding it
- Read `institute_id` from a request body
- Edit an already-applied migration
- Call another module's repository instead of its service
- Hardcode values
- Skip validation
- Skip authentication
- Skip authorization
- Skip logging
- Skip error handling
- Create duplicate modules
- Create duplicate helper functions
- Create duplicate constants
- Ignore existing project architecture
- Introduce a new coding style when one already exists
- Use console.log()

# 21. Pull Request Checklist

Before code is merged

✓ ES Modules Used (No require / module.exports)

✓ Relative Imports Include .js Extension

✓ Import Order Followed

✓ Validation Added

✓ SQL Parameterised

✓ Tenant Queries Scoped By institute_id

✓ Indexes Added For New Filters And Sorts

✓ Migration Added (Never Edited)

✓ Business Logic Inside Service

✓ Controller Lightweight

✓ Standard API Response

✓ Error Handling Implemented

✓ Logger Used

✓ No console.log()

✓ Naming Convention Followed

✓ Constants Used

✓ Documentation Updated

✓ Security Reviewed

✓ Performance Reviewed

✓ AI Rules Followed

# 22. Production security verification

- Enforce Helmet and API CSP, HSTS in HTTPS production, no framing, nosniff, referrer and permissions policies; no-store for authenticated responses. Do not enable obsolete browser XSS auditors.
- Use secure HttpOnly host-scoped cookies, CSRF tokens and Origin validation for cookie-authenticated writes. Mobile tokens go in secure storage.
- Validate ownership on each request; rate-limit by account and IP; enforce file caps, MIME sniffing, pagination and query timeouts.
- Run lint, tests, secret scanning, dependency audit and tenant isolation integration tests in CI. A documented control is not implemented until verified.
- Follow ARCHITECTURE.md for connection security, pooling, migrations, RLS, routing and provisioning.

---

# Final Engineering Principle

When multiple implementations are possible, AI must always choose the solution that

- Follows the existing project architecture
- Reuses existing modules
- Minimizes duplication
- Improves maintainability
- Is easy to understand
- Is scalable
- Is consistent with company engineering standards

Consistency is always preferred over cleverness.

If the project already follows an established pattern, AI must extend that pattern instead of introducing a new one.
