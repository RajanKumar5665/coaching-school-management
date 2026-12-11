# Institute Module

## Purpose

Provisions and manages multi-tenant school and coaching institutes (`edu.institutes`), atomic onboarding (owner user, membership, defaults, subdomain/custom domain, subscription, registration QR), and status lifecycle (`ACTIVE` / `SUSPENDED`).

## Dependencies

- `src/modules/user/user.service.js`
- `src/modules/subscription/subscription.service.js`
- `src/modules/domain/domain.service.js`
- `src/modules/audit/audit.service.js`
- `src/integrations/email/email.integration.js`
- `src/integrations/sms/sms.integration.js`

## Web address and modules

- The institute's `slug` is its web address: the web app opens its own staff sign-in at `/<slug>` and its student app at `/<slug>/student`. `GET /api/v1/public/institutes/:webAddress` (no token, rate limited) returns only code, name, type, web address and logo of an active institute, or `404`. Addresses the web app uses itself (`RESERVED_WEB_ADDRESSES`) are refused at creation.
- Modules of a new institute: the operator's `modules` list (strict: a coming-soon module is an error), else the plan's `features.modules` (coming-soon ones stay coming soon), else the catalogue defaults. `GET /operator/institutes/module-catalog` lists the catalogue for the onboarding page.
- Links to an institute's site come from `instituteSiteUrl` (`site-url.js`): `<portal>/<slug>` when `INSTITUTE_SITE_MODE=path`, `https://<slug>.<PLATFORM_BASE_DOMAIN>` when `subdomain`. Invitation links use it.
- `POST /operator/institutes/:id/owner-invitation/link` (recent password + code) returns a copyable owner activation link (see the invitation module); `409` once the owner has activated.
