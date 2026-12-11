import bcrypt from 'bcryptjs';

import { env } from '../../config/env.js';
import { withAuthTransaction } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { userRepository } from './user.repository.js';

export const getProfile = async (userId) => {
  return withAuthTransaction({ actor: `user:${userId}`, userId }, async () => {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new AppError('User account not found.', {
        statusCode: 404,
        code: ERROR_CODES.NOT_FOUND,
      });
    }
    const memberships = await userRepository.listMembershipsForUser(userId);
    return { user, memberships };
  });
};

// Must be called inside an active operator or institute transaction. New accounts get NO password:
// they are activated through a single-use invitation (SRS identity rules; no temporary passwords).
export const findOrCreateInstituteUser = async ({ email, phone, fullName }) => {
  const existing = await userRepository.findByEmailOrPhone({ email, phone });
  if (existing) {
    const { hasPassword, ...user } = existing;
    return { user, isNewUser: false, needsActivation: !hasPassword };
  }
  const created = await userRepository.createUser({ email, phone, fullName });
  return { user: created, isNewUser: true, needsActivation: true };
};

/** Sets a password chosen by the user (invitation acceptance). Inside the caller's transaction. */
export const setUserPassword = async (userId, password) => {
  const updated = await userRepository.setPasswordHash(userId, await bcrypt.hash(password, env.BCRYPT_ROUNDS));
  if (!updated) throw new AppError('Account not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
};

// Membership helpers for institute modules (call inside the institute transaction).
export const addInstituteMember = async ({ instituteId, userId, roleCode, customPermissions = [] }) => {
  const member = await userRepository.addMembership({ instituteId, userId, roleCode, customPermissions });
  if (!member) {
    throw new AppError(`Role ${roleCode} is not configured.`, {
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
    });
  }
  return member;
};

export const setMemberCustomPermissions = async (instituteId, memberId, permissions) => {
  const updated = await userRepository.setMemberCustomPermissions(instituteId, memberId, permissions);
  if (!updated) {
    throw new AppError('Member not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
  return updated;
};

export const setMemberStatus = async (instituteId, memberId, status) =>
  userRepository.setMemberStatus(instituteId, memberId, status);

/**
 * Mirrors a central user + membership into the institute's tenant store (inside a routed transaction),
 * so tenant tables can reference them. Central rows stay authoritative for sign-in and permissions.
 */
export const mirrorLocalMembership = async ({ user, member }) => {
  await userRepository.upsertLocalUser({ id: user.id, email: user.email, phone: user.phone, fullName: user.fullName });
  await userRepository.upsertLocalMember({
    id: member.id,
    instituteId: member.institute_id,
    userId: member.user_id,
    roleId: member.role_id,
    status: member.status,
    customPermissions: member.custom_permissions,
  });
};

/** Central read of a membership (inside a central transaction). */
export const findInstituteMember = (instituteId, memberId) => userRepository.findMember(instituteId, memberId);

/** Compensation when a later tenant step fails: removes the central membership (soft delete). */
export const removeInstituteMember = (instituteId, memberId) => userRepository.softDeleteMember(instituteId, memberId);
