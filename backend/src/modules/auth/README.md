# Auth Module

## Purpose

Handles Institute/Teacher/Student/Parent authentication (password, mobile OTP with claim-before-compare, refresh token rotation with replay family revocation, device sessions) and institute-scoped RBAC context resolution.

## API Endpoints

- `POST /api/v1/auth/login`
- `POST /api/v1/auth/otp/request`
- `POST /api/v1/auth/otp/verify`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `POST /api/v1/auth/logout-all`
- `GET /api/v1/auth/sessions`
- `GET /api/v1/auth/me`
- `GET /api/v1/auth/institute-context`
