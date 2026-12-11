# Integration Module

## Purpose

Stores each institute's provider settings for WhatsApp, SMS, email and payments. Only the vendor (operator) can view or change them; the institute portal has no integrations API.

Settings are stored only. Payment collection (Phase 6) and messaging (Phase 10) will read them when those features are built.

## Files

- `integration.constants.js`: channels and the provider catalogue (settings and secret names per provider).
- `integration.validation.js`: Joi schemas. Field names are checked against the chosen provider in the service.
- `integration.repository.js`: `edu.institute_integrations` on the main database, as `edu_operator`.
- `integration.service.js`: list, save, encryption and audit.

## API (`/api/v1/operator/institutes`)

- `GET /integration-providers`: the provider catalogue (field names only).
- `GET /:id/integrations`: an institute's configured channels.
- `PUT /:id/integrations/:channel`: create or replace a channel's provider (`WHATSAPP`, `SMS`, `EMAIL`, `PAYMENTS`).
  - Requires recent operator authentication (password and authenticator code).

## Rules

- One provider per institute and channel.
- Every setting of the chosen provider is required.
- Secrets are required on first save and whenever the provider changes. Otherwise a missing secret keeps its stored value.
- Secrets are encrypted with AES-GCM (`key-provider.integration.js`), bound to the institute and channel. Responses, logs and audit rows contain secret names only, never values.
- An existing channel needs its `version`. A stale version gets 409 `STALE_RESOURCE`.
- The institute database role can read only the `channel` and `status` columns of its own rows (for the setup checklist). Settings and secrets stay operator-only.
