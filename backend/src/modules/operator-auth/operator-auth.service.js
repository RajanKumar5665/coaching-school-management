import crypto from 'node:crypto';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';

import { env } from '../../config/env.js';
import { withOperatorTransaction } from '../../database/transaction.js';
import { decryptSecret, encryptSecret } from '../../integrations/keys/key-provider.integration.js';
import { ERROR_CODES, PORTAL_AUDIENCES, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { generateOpaqueToken, sha256Hex } from '../../shared/utils/crypto.util.js';
import { buildOtpauthUrl, generateTotpSecret, matchTotpStep } from '../../shared/utils/totp.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { MFA_CHALLENGE_TTL_MS, RECENT_AUTH_MAX_AGE_MS, REFRESH_TTL_MS } from './operator-auth.constants.js';
import { operatorAuthRepository } from './operator-auth.repository.js';

// Precomputed dummy hash so unknown operator emails still pay bcrypt timing cost.
const DUMMY_PASSWORD_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8uP2vY/2mP2l8XQp9pP7e2fE0V1C5G';

const unauthenticated = (message) => new AppError(message, { statusCode: 401, code: ERROR_CODES.UNAUTHENTICATED });
const invalidCredentials = () =>
  new AppError('Invalid email or password.', { statusCode: 401, code: ERROR_CODES.INVALID_CREDENTIALS });
const invalidMfa = () =>
  new AppError('Invalid or expired verification code.', { statusCode: 401, code: ERROR_CODES.MFA_INVALID });

const mfaAad = (operatorId) => `operator-mfa:${operatorId}`;

/** Access tokens carry the session id (revocation is checked per request) and how the session authenticated. */
const signOperatorAccessToken = (operatorUser, session) =>
  jwt.sign(
    {
      sub: operatorUser.id,
      sid: session.id,
      role: ROLES.OPERATOR,
      amr: session.mfa_verified_at ? ['pwd', 'otp'] : ['pwd'],
      auth_time: Math.floor(new Date(session.authenticated_at).getTime() / 1000),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN, audience: PORTAL_AUDIENCES.OPERATOR, algorithm: 'HS256' },
  );

const startSession = async (operator, { ipAddress, userAgent, mfaVerified }) => {
  const rawRefreshToken = generateOpaqueToken(32);
  const session = await operatorAuthRepository.createSession({
    operatorUserId: operator.id,
    refreshTokenHash: sha256Hex(rawRefreshToken),
    tokenFamily: crypto.randomUUID(),
    ipAddress,
    userAgent,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    mfaVerifiedAt: mfaVerified ? new Date() : null,
  });
  await operatorAuthRepository.touchLastLogin(operator.id);
  const profile = await operatorAuthRepository.findById(operator.id);
  return {
    accessToken: signOperatorAccessToken(operator, session),
    refreshToken: rawRefreshToken,
    operator: profile,
    mfaEnrollmentRequired: !mfaVerified,
  };
};

const verifyTotpForOperator = async (operatorId, code) => {
  const operator = await operatorAuthRepository.findById(operatorId, { includeHidden: true });
  if (!operator?.mfaSecretEncrypted) return null;
  const secret = decryptSecret(
    { ciphertext: operator.mfaSecretEncrypted, keyId: operator.mfaKeyId },
    mfaAad(operatorId),
  );
  const step = matchTotpStep(secret, code);
  if (step === null) return null;
  // Rejects a code whose step was already used (replay within the drift window).
  return (await operatorAuthRepository.acceptTotpStep(operatorId, step)) ? operator : null;
};

/**
 * Step 1. Password check. Operators with MFA get a short-lived challenge instead of tokens; operators
 * without MFA get a session that can only enrol MFA (every other operator route requires MFA).
 */
export const loginOperator = async ({ email, password, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const operator = await operatorAuthRepository.findByEmailForAuth(email);
      const passwordMatches = await bcrypt.compare(password, operator?.passwordHash || DUMMY_PASSWORD_HASH);
      if (!operator || !passwordMatches || !operator.isActive) throw invalidCredentials();

      if (operator.mfaEnabledAt) {
        const rawChallenge = generateOpaqueToken(32);
        const challenge = await operatorAuthRepository.createMfaChallenge({
          operatorUserId: operator.id,
          challengeHash: sha256Hex(rawChallenge),
          expiresAt: new Date(Date.now() + MFA_CHALLENGE_TTL_MS),
          ipAddress,
          userAgent,
        });
        await recordAudit({
          actor: `operator:${operator.id}`,
          action: 'OPERATOR_PASSWORD_VERIFIED',
          resourceType: 'operator_user',
          resourceId: operator.id,
          ipAddress,
          userAgent,
        });
        return { mfaRequired: true, challengeToken: rawChallenge, expiresAt: challenge.expires_at };
      }

      const result = await startSession(operator, { ipAddress, userAgent, mfaVerified: false });
      await recordAudit({
        actor: `operator:${operator.id}`,
        action: 'OPERATOR_LOGIN_MFA_ENROLLMENT_REQUIRED',
        resourceType: 'operator_user',
        resourceId: operator.id,
        ipAddress,
        userAgent,
      });
      return { mfaRequired: false, ...result };
    },
    { actor: 'operator:login', reason: 'operator sign-in' },
  );

/** Step 2. TOTP check against the challenge. The attempt is claimed and committed before comparing. */
export const verifyOperatorMfa = async ({ challengeToken, code, ipAddress = null, userAgent = null }) => {
  const claimed = await withOperatorTransaction(
    () => operatorAuthRepository.claimMfaChallengeAttempt(sha256Hex(challengeToken)),
    { actor: 'operator:mfa-claim', reason: 'claim operator MFA attempt' },
  );
  if (!claimed) throw invalidMfa();

  return withOperatorTransaction(
    async () => {
      const operator = await verifyTotpForOperator(claimed.operator_user_id, code);
      if (!operator || !operator.isActive) throw invalidMfa();
      if (!(await operatorAuthRepository.consumeMfaChallenge(claimed.id))) throw invalidMfa();
      const result = await startSession(operator, { ipAddress, userAgent, mfaVerified: true });
      await recordAudit({
        actor: `operator:${operator.id}`,
        action: 'OPERATOR_LOGIN',
        resourceType: 'operator_user',
        resourceId: operator.id,
        ipAddress,
        userAgent,
        metadata: { mfa: true },
      });
      return result;
    },
    { actor: `operator:${claimed.operator_user_id}`, reason: 'operator MFA sign-in' },
  );
};

/** Enrolment, step 1: generate and store (encrypted) a new secret. Shown to the operator once. */
export const startMfaEnrollment = async (actor) =>
  withOperatorTransaction(
    async () => {
      if (actor.operator.mfaEnabledAt) {
        throw new AppError('MFA is already enabled for this account.', {
          statusCode: 409,
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
        });
      }
      const secret = generateTotpSecret();
      await operatorAuthRepository.setPendingMfaSecret(actor.actorId, encryptSecret(secret, mfaAad(actor.actorId)));
      const otpauthUrl = buildOtpauthUrl({ issuer: env.MFA_ISSUER, account: actor.operator.email, secret });
      return { secret, otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl) };
    },
    { actor: `operator:${actor.actorId}`, reason: 'start operator MFA enrolment' },
  );

/** Enrolment, step 2: confirm a code, enable MFA and upgrade the current session. */
export const confirmMfaEnrollment = async (actor, { code }) =>
  withOperatorTransaction(
    async () => {
      if (actor.operator.mfaEnabledAt) {
        throw new AppError('MFA is already enabled for this account.', {
          statusCode: 409,
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
        });
      }
      const operator = await verifyTotpForOperator(actor.actorId, code);
      if (!operator) throw invalidMfa();
      await operatorAuthRepository.enableMfa(actor.actorId);
      const session = await operatorAuthRepository.markSessionAuthenticated(actor.session.id, { mfa: true });
      await recordAudit({
        actor: `operator:${actor.actorId}`,
        action: 'OPERATOR_MFA_ENABLED',
        resourceType: 'operator_user',
        resourceId: actor.actorId,
      });
      return { accessToken: signOperatorAccessToken(operator, session) };
    },
    { actor: `operator:${actor.actorId}`, reason: 'confirm operator MFA enrolment' },
  );

/** Fresh password + TOTP. Credential-changing routes require this within RECENT_AUTH_MAX_AGE_MS. */
export const reauthenticateOperator = async (actor, { password, code }) =>
  withOperatorTransaction(
    async () => {
      const operator = await operatorAuthRepository.findByEmailForAuth(actor.operator.email);
      const passwordMatches = await bcrypt.compare(password, operator?.passwordHash || DUMMY_PASSWORD_HASH);
      if (!operator || !passwordMatches) throw invalidCredentials();
      if (!(await verifyTotpForOperator(actor.actorId, code))) throw invalidMfa();
      const session = await operatorAuthRepository.markSessionAuthenticated(actor.session.id, { mfa: true });
      await recordAudit({
        actor: `operator:${actor.actorId}`,
        action: 'OPERATOR_REAUTHENTICATED',
        resourceType: 'operator_user',
        resourceId: actor.actorId,
      });
      return {
        accessToken: signOperatorAccessToken(operator, session),
        validForSeconds: RECENT_AUTH_MAX_AGE_MS / 1000,
      };
    },
    { actor: `operator:${actor.actorId}`, reason: 'operator re-authentication' },
  );

/**
 * Rotation in one transaction: the presented token's row is locked, so of two concurrent refreshes the
 * second sees a revoked row and triggers family revocation (replay). Audience and auth time carry over.
 */
export const refreshOperatorSession = async ({ refreshToken, ipAddress = null, userAgent = null }) => {
  const result = await withOperatorTransaction(
    async () => {
      const session = await operatorAuthRepository.lockSessionByTokenHash(sha256Hex(refreshToken));
      if (!session) throw unauthenticated('Invalid refresh token.');
      if (session.revoked_at) {
        await operatorAuthRepository.revokeTokenFamily(session.token_family);
        return { replayed: true };
      }
      if (new Date(session.expires_at).getTime() <= Date.now()) throw unauthenticated('Refresh token has expired.');
      const operator = await operatorAuthRepository.findById(session.operator_user_id);
      if (!operator || !operator.isActive) throw unauthenticated('Operator account is inactive.');

      await operatorAuthRepository.revokeSessionById(session.id);
      const nextRefreshToken = generateOpaqueToken(32);
      const next = await operatorAuthRepository.createSession({
        operatorUserId: operator.id,
        refreshTokenHash: sha256Hex(nextRefreshToken),
        tokenFamily: session.token_family,
        ipAddress,
        userAgent,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        authenticatedAt: session.authenticated_at,
        mfaVerifiedAt: session.mfa_verified_at,
      });
      return {
        replayed: false,
        tokens: { accessToken: signOperatorAccessToken(operator, next), refreshToken: nextRefreshToken },
      };
    },
    { actor: 'operator:refresh', reason: 'operator session refresh' },
  );
  if (result.replayed) {
    throw new AppError('Refresh token reuse detected. Session family revoked.', {
      statusCode: 401,
      code: ERROR_CODES.TOKEN_REPLAY_DETECTED,
    });
  }
  return result.tokens;
};

export const logoutOperator = async ({ refreshToken }) =>
  withOperatorTransaction(
    async () => {
      const session = await operatorAuthRepository.lockSessionByTokenHash(sha256Hex(refreshToken));
      if (session && !session.revoked_at) await operatorAuthRepository.revokeSessionById(session.id);
      return { loggedOut: true };
    },
    { actor: 'operator:logout', reason: 'operator logout' },
  );

/** Request guard: the access token's session must still be live; MFA state comes from the session. */
export const loadOperatorActor = async (claims) =>
  withOperatorTransaction(
    async () => {
      if (!claims.sid) throw unauthenticated('Session is no longer valid.');
      const operator = await operatorAuthRepository.findById(claims.sub);
      if (!operator || !operator.isActive) throw unauthenticated('Operator account is inactive or missing.');
      const session = await operatorAuthRepository.findActiveSession(claims.sid, operator.id);
      if (!session) throw unauthenticated('Session is no longer valid.');
      return {
        actorType: 'operator_user',
        actorId: operator.id,
        actorString: `operator:${operator.id}`,
        role: ROLES.OPERATOR,
        operator,
        session,
        mfaVerified: session.mfa_verified_at !== null,
        recentlyAuthenticated: Date.now() - new Date(session.authenticated_at).getTime() <= RECENT_AUTH_MAX_AGE_MS,
      };
    },
    { actor: `operator:${claims.sub}`, reason: 'authenticate operator request' },
  );
