# Tenant Database Module

## Purpose

Lifecycle of each institute's tenant store: verification of prepared dedicated databases, encrypted routing configuration (router role only), tenant initialisation during provisioning, status, re-verification and credential rotation.

## Collaborators

- `src/database/connection-policy.js` - URL and destination policy, DNS pinning.
- `src/database/database-manager.js` - routing and pools (no fallback).
- `src/database/schema-validator.js` - read-only schema, role and identity inspection.
- `integrations/keys` - authenticated encryption of URLs.

## Rules

The URL is write-only: never returned, logged, audited or put in jobs. Nothing here runs DDL or migrations on a customer database. Identity binding happens once, through `edu.claim_database_identity`.
