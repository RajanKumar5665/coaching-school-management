# Outbox Module

## Purpose

Transactional outbox: events are inserted in the business transaction and delivered after commit (ARCHITECTURE §6).

## Delivery

`dispatchOutbox()` claims due events with `FOR UPDATE SKIP LOCKED` and a 120 s lease, runs the registered handler outside any transaction, then marks it DELIVERED, or FAILED with exponential backoff (30 s up to 1 h). After 8 attempts it becomes DEAD. Run `npm run outbox:dispatch` (add `--watch` to poll); a BullMQ job replaces this once Redis is enabled.

## Rules

Payloads never carry secrets. Idempotency keys are unique, so a repeated enqueue is ignored.
