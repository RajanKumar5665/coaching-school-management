# Domain Module

## Purpose

Manages platform subdomains and custom domains for institutes (`edu.institute_domains`), DNS TXT/CNAME verification via `node:dns/promises`, SSL status, and domain activation/suspension.

## Dependencies

- `src/integrations/dns/dns.integration.js`
- `src/modules/subscription/subscription.service.js`
- `src/modules/audit/audit.service.js`
