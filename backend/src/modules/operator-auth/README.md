# Operator Auth Module

## Purpose

Handles authentication, JWT issuance (`aud: 'operator'`), and refresh-token rotation with replay detection for SaaS Platform Operators (`edu.operator_users`).

## API Endpoints

- `POST /api/v1/operator/auth/login`
- `POST /api/v1/operator/auth/refresh`
- `POST /api/v1/operator/auth/logout`

## Dependencies

- `src/database/transaction.js` (`withOperatorTransaction`)
- `src/modules/audit/audit.service.js`
