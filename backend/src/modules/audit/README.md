# Audit Module

## Purpose

Records immutable audit trail entries (`edu.audit_logs`) inside active database transactions (`app.actor` enforced by PostgreSQL trigger `trg_audit_logs_require_actor`).

## Dependencies

- `src/database/query.js`
- `src/database/mapper.js`

## Notes

- `edu.audit_logs` is insert-only (`UPDATE` and `DELETE` fail with `SQLSTATE ED001`).
