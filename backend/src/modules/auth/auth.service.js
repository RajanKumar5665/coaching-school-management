import crypto from 'node:crypto';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { env } from '../../config/env.js';
import { bindAuthenticatedUser, withAuthTransaction, withInstituteTransaction } from '../../database/transaction.js';
import { sendSms } from '../../integrations/sms/sms.integration.js';
import {
  ERROR_CODES,
  INSTITUTE_STATUS,
  MEMBER_STATUS,
  PORTAL_AUDIENCES,
} from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import {
  generateNumericOtp,
  generateOpaqueToken,
  sha256Hex,
  timingSafeEqualHex,
} from '../../shared/utils/crypto.util.js';
import { userRepository } from '../user/user.repository.js';
import { getInstituteRoute } from '../../database/database-manager.js';
import { loadModuleStates } from '../entitlement/entitlement.service.js';
import { authRepository } from './auth.repository.js';

const DUMMY_PASSWORD_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8uP2vY/2mP2l8XQp9pP7e2fE0V1C5G';
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Access tokens carry the session id (revocation is checked on every request) and its audience.
const signTenantAccessToken = (user, session) =>
  jwt.sign(
    {
      sub: user.id,
      sid: session.id,
      auth_time: Math.floor(new Date(session.authenticated_at).getTime() / 1000),
    },
    env.JWT_ACCESS_SECRET,
    {
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
      audience: session.audience,
      algorithm: 'HS256',
    },
  );

const issueSessionPair = async ({
  user,
  portal,
  deviceId = null,
  deviceName = null,
  ipAddress = null,
  userAgent = null,
}) => {
  const rawRefreshToken = generateOpaqueToken(32);
  const tokenFamily = crypto.randomUUID();

  const session = await authRepository.createSession({
    userId: user.id,
    audience: portal,
    refreshTokenHash: sha256Hex(rawRefreshToken),
    tokenFamily,
    deviceId,
    deviceName,
    ipAddress,
    userAgent,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });

  await userRepository.touchLastLogin(user.id);
  // Credentials are verified: let RLS show this user their own memberships (app.user_id was empty).
  await bindAuthenticatedUser(user.id);
  const memberships = await userRepository.listMembershipsForUser(user.id);
  const { passwordHash: _removed, ...safeUser } = user;

  return {
    accessToken: signTenantAccessToken(user, session),
    refreshToken: rawRefreshToken,
    user: safeUser,
    memberships,
  };
};

export const loginWithPassword = async ({
  email,
  password,
  portal = PORTAL_AUDIENCES.INSTITUTE,
  deviceId = null,
  deviceName = null,
  ipAddress = null,
  userAgent = null,
}) => {
  return withAuthTransaction({ actor: 'auth:password-login' }, async () => {
    const user = await userRepository.findForAuthByEmail(email);
    const hashToCompare = user?.passwordHash || DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(password, hashToCompare);

    if (!user || !passwordMatches || !user.isActive) {
      throw new AppError('Invalid email or password.', {
        statusCode: 401,
        code: ERROR_CODES.INVALID_CREDENTIALS,
      });
    }

    return issueSessionPair({ user, portal, deviceId, deviceName, ipAddress, userAgent });
  });
};

export const requestMobileOtp = async ({ phone, purpose }) => {
  return withAuthTransaction({ actor: 'auth:otp-request' }, async () => {
    const otp = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + env.OTP_EXPIRY_SECONDS * 1000);

    const challenge = await authRepository.createOtpChallenge({
      target: phone,
      channel: 'SMS',
      purpose,
      codeHash: sha256Hex(otp),
      maxAttempts: env.OTP_MAX_ATTEMPTS,
      expiresAt,
    });

    await sendSms({
      to: phone,
      templateId: 'AUTH_LOGIN_OTP',
      message: `Your Education SaaS verification code is ${otp}. Valid for 5 minutes.`,
      approved: true,
    });

    return {
      challengeId: challenge.id,
      expiresInSeconds: env.OTP_EXPIRY_SECONDS,
    };
  });
};

export const verifyMobileOtp = async ({
  challengeId,
  phone,
  otp,
  fullName = null,
  portal = PORTAL_AUDIENCES.STUDENT,
  deviceId = null,
  deviceName = null,
  ipAddress = null,
  userAgent = null,
}) => {
  // Commit attempt claim in its own transaction so an invalid OTP throw does not roll back the attempt counter.
  const claimed = await withAuthTransaction({ actor: 'auth:otp-claim' }, async () => {
    const row = await authRepository.claimOtpAttempt({ challengeId, target: phone });
    if (row) {
      return row;
    }

    const state = await authRepository.findOtpChallengeState({ challengeId, target: phone });
    if (state && state.attempts >= state.max_attempts) {
      throw new AppError('Maximum OTP verification attempts exceeded.', {
        statusCode: 401,
        code: ERROR_CODES.OTP_LOCKED,
      });
    }
    throw new AppError('OTP challenge is invalid or expired.', {
      statusCode: 401,
      code: ERROR_CODES.OTP_INVALID_OR_EXPIRED,
    });
  });

  const valid = timingSafeEqualHex(sha256Hex(otp), claimed.code_hash);
  if (!valid) {
    throw new AppError('Invalid OTP code.', {
      statusCode: 401,
      code: ERROR_CODES.OTP_INVALID_OR_EXPIRED,
    });
  }

  return withAuthTransaction({ actor: 'auth:otp-verify' }, async () => {
    const consumed = await authRepository.markOtpConsumed(claimed.id);
    if (!consumed) {
      throw new AppError('OTP challenge has already been used.', {
        statusCode: 401,
        code: ERROR_CODES.OTP_INVALID_OR_EXPIRED,
      });
    }

    let user = await userRepository.findForAuthByPhone(phone);
    if (!user) {
      if (claimed.purpose !== 'REGISTER') {
        throw new AppError('No account registered with this mobile number.', {
          statusCode: 401,
          code: ERROR_CODES.INVALID_CREDENTIALS,
        });
      }
      user = await userRepository.createUser({
        phone,
        fullName: fullName || `Student ${phone.slice(-4)}`,
      });
    }

    if (!user.isActive) {
      throw new AppError('User account is suspended or inactive.', {
        statusCode: 401,
        code: ERROR_CODES.UNAUTHENTICATED,
      });
    }

    return issueSessionPair({ user, portal, deviceId, deviceName, ipAddress, userAgent });
  });
};

/**
 * Rotation in one transaction on the locked session row: audience and auth time carry over from the
 * stored session (never from the request); a reused token revokes the whole family.
 */
export const refreshSession = async ({ refreshToken, ipAddress = null, userAgent = null }) => {
  const result = await withAuthTransaction({ actor: 'auth:refresh' }, async () => {
    const session = await authRepository.lockSessionByTokenHash(sha256Hex(refreshToken));
    if (!session) {
      throw new AppError('Invalid refresh token.', { statusCode: 401, code: ERROR_CODES.UNAUTHENTICATED });
    }
    if (session.revoked_at) {
      await authRepository.revokeTokenFamily(session.token_family);
      return { replayed: true };
    }
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      throw new AppError('Refresh token has expired.', { statusCode: 401, code: ERROR_CODES.UNAUTHENTICATED });
    }
    const user = await userRepository.findById(session.user_id);
    if (!user || !user.isActive) {
      throw new AppError('User account is inactive.', { statusCode: 401, code: ERROR_CODES.UNAUTHENTICATED });
    }

    await authRepository.revokeSessionById(session.id);
    const nextRefreshToken = generateOpaqueToken(32);
    const next = await authRepository.createSession({
      userId: user.id,
      audience: session.audience,
      refreshTokenHash: sha256Hex(nextRefreshToken),
      tokenFamily: session.token_family,
      deviceId: session.device_id,
      deviceName: session.device_name,
      ipAddress,
      userAgent,
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      authenticatedAt: session.authenticated_at,
    });
    return {
      replayed: false,
      tokens: { accessToken: signTenantAccessToken(user, next), refreshToken: nextRefreshToken },
    };
  });

  if (result.replayed) {
    throw new AppError('Refresh token reuse detected. Session family revoked.', {
      statusCode: 401,
      code: ERROR_CODES.TOKEN_REPLAY_DETECTED,
    });
  }
  return result.tokens;
};

export const logout = async ({ refreshToken }) => {
  return withAuthTransaction({ actor: 'auth:logout' }, async () => {
    const session = await authRepository.lockSessionByTokenHash(sha256Hex(refreshToken));
    if (session && !session.revoked_at) {
      await authRepository.revokeSessionById(session.id);
    }
    return { loggedOut: true };
  });
};

export const logoutAll = async (userId) => {
  return withAuthTransaction({ actor: `user:${userId}`, userId }, async () => {
    await authRepository.revokeAllUserSessions(userId);
    return { loggedOutAll: true };
  });
};

export const listMySessions = async (userId) => {
  return withAuthTransaction({ actor: `user:${userId}`, userId }, async () => {
    return authRepository.listActiveSessions(userId);
  });
};

export const loadTenantActor = async (claims) => {
  return withAuthTransaction({ actor: `user:${claims.sub}`, userId: claims.sub }, async () => {
    const user = await userRepository.findById(claims.sub);
    if (!user || !user.isActive) {
      throw new AppError('Account is inactive or missing.', {
        statusCode: 401,
        code: ERROR_CODES.UNAUTHENTICATED,
      });
    }
    // The access token is only as good as its session: logout and replay revocation take effect immediately.
    const audience = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud;
    const session = claims.sid ? await authRepository.findActiveSession(claims.sid, user.id, audience) : null;
    if (!session) {
      throw new AppError('Session is no longer valid.', { statusCode: 401, code: ERROR_CODES.UNAUTHENTICATED });
    }
    return {
      audience: session.audience,
      sessionId: session.id,
      actorType: 'tenant_user',
      actorId: user.id,
      actorString: `user:${user.id}`,
      user,
    };
  });
};

export const resolveMembershipAndPermissions = async ({ instituteId, userId }) => {
  return withInstituteTransaction({ instituteId, actor: `user:${userId}`, userId }, async () => {
    const membership = await authRepository.resolveInstituteMembership({ instituteId, userId });
    if (!membership || membership.member_status !== MEMBER_STATUS.ACTIVE) {
      throw new AppError('You do not have active access to this institute.', {
        statusCode: 403,
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
      });
    }

    if (membership.institute_status === INSTITUTE_STATUS.SUSPENDED) {
      throw new AppError('This institute account is currently suspended.', {
        statusCode: 403,
        code: ERROR_CODES.INSTITUTE_SUSPENDED,
      });
    }
    // Routing stays disabled until provisioning has activated the institute (ARCHITECTURE §3 step 8).
    if (membership.institute_status !== INSTITUTE_STATUS.ACTIVE) {
      throw new AppError('This institute is being set up and is not available yet.', {
        statusCode: 503,
        code: ERROR_CODES.TENANT_DATABASE_UNAVAILABLE,
      });
    }
    const route = await getInstituteRoute(membership.institute_id);

    const basePermissions = await authRepository.listRolePermissions(membership.role_id);
    const customPermissions = Array.isArray(membership.custom_permissions) ? membership.custom_permissions : [];

    return {
      instituteId: membership.institute_id,
      instituteCode: membership.institute_code,
      instituteName: membership.institute_name,
      instituteType: membership.institute_type,
      // The institute's web address: its own sign-in pages are /<webAddress> and /<webAddress>/student.
      webAddress: membership.institute_web_address,
      memberId: membership.member_id,
      roleCode: membership.role_code,
      permissions: [...new Set([...basePermissions, ...customPermissions])],
      modules: await loadModuleStates(membership.institute_id),
      databaseMode: route?.mode ?? null,
    };
  });
};
