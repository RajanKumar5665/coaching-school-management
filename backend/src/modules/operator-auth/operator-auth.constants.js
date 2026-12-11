export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
// Credential-changing operator actions (e.g. dedicated database credentials) need a sign-in this recent.
export const RECENT_AUTH_MAX_AGE_MS = 5 * 60 * 1000;
