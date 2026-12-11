# Invitation Module

## Purpose

Single-use, expiring account activation for owners and teachers. Replaces generated passwords.

## Flow

1. `createInvitation` (inside the business transaction) records the invitation and queues an `INVITATION_ISSUE` outbox event. No token exists yet.
2. The outbox handler mints a random token, stores only its SHA-256, commits, then emails `${PUBLIC_BASE_URL}/activate#token=...` outside any transaction. A resend replaces an unused token.
3. `acceptInvitation` claims the token with one conditional UPDATE and sets the password in the same institute transaction, with an audit row.

## Notes

Existing accounts get an `ACCESS_GRANTED_NOTICE` event instead of an invitation. Tokens never appear in the database, outbox payloads or logs.

## Links to share

Email delivery is a placeholder (`sendEmail` logs only), so authorised callers can also get the link itself: `issueInvitationLink` mints a fresh token (only its hash is stored, the previous link stops working), audits `INVITATION_LINK_ISSUED` and returns `{ url, expiresAt, email, fullName }` once. Links point at the institute's web address: `/<web-address>/activate` for staff, `/<web-address>/student/activate` for students. Accepting returns `{ activated, webAddress, portal }` so the page can send the person to the right sign-in.
