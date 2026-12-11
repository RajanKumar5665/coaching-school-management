import { withInstituteTransaction, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { branchRepository } from '../branch/branch.repository.js';
import { INVITATION_PURPOSE } from '../invitation/invitation.constants.js';
import {
  createInvitation,
  findOpenInvitation,
  issueInvitationLink,
  notifyAccessGranted,
} from '../invitation/invitation.service.js';
import { syncRolesToTenantStore } from '../tenant-database/tenant-database.service.js';
import { userRepository } from '../user/user.repository.js';
import {
  addInstituteMember,
  findOrCreateInstituteUser,
  mirrorLocalMembership,
  removeInstituteMember,
} from '../user/user.service.js';
import { studentRepository } from './student.repository.js';

// A student's own sign-in (student portal): a STUDENT membership linked to the student record, with access
// to the student's branch only. The membership's role decides what the student may do (take online tests).

const centralTx = (ctx, fn) =>
  withInstituteTransaction({ instituteId: ctx.instituteId, actor: `user:${ctx.userId}`, userId: ctx.userId }, fn);

const conflict = (message) => new AppError(message, { statusCode: 409, code: ERROR_CODES.DUPLICATE_RESOURCE });

const loadTarget = async (ctx, studentId) => {
  const student = await studentRepository.findAccountTarget(ctx.instituteId, studentId);
  if (!student) throw new AppError('Student not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  if (student.userId) throw conflict('This student already has a sign-in.');
  if (student.status !== 'ACTIVE') {
    throw new AppError('Only active students can be given a sign-in.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  if (!student.email) {
    throw new AppError('Add the student’s email address first; the activation link is sent there.', {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  }
  return student;
};

/**
 * Staged like staff creation (central and tenant stores may be different databases):
 * 1. tenant: the student (visible to the caller, active, with an email, no sign-in yet);
 * 2. central: user + STUDENT membership;
 * 3. tenant: role catalogue (dedicated), mirror, branch access, link, audit; on failure step 2 is undone;
 * 4. central: activation invitation, or an access notice when the account already has a password.
 */
export const grantStudentSignIn = async (ctx, studentId) => {
  const target = await withTenantContext(ctx, () => loadTarget(ctx, studentId));

  const central = await centralTx(ctx, async () => {
    const role = await userRepository.findRoleWithPermissions(ROLES.STUDENT);
    if (!role) {
      throw new AppError('Role STUDENT is not configured.', {
        statusCode: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        isOperational: false,
      });
    }
    const { user, needsActivation } = await findOrCreateInstituteUser({
      email: target.email,
      fullName: target.fullName,
    });
    try {
      const member = await addInstituteMember({
        instituteId: ctx.instituteId,
        userId: user.id,
        roleCode: ROLES.STUDENT,
      });
      return { user, member, needsActivation, role };
    } catch (err) {
      if (err.code === ERROR_CODES.DUPLICATE_RESOURCE || err.code === '23505') {
        throw conflict('This email already belongs to someone in the institute. Use the student’s own email.');
      }
      throw err;
    }
  });

  try {
    const { id, code, name, scope, description } = central.role;
    await syncRolesToTenantStore(ctx.instituteId, [{ id, code, name, scope, description }]);
    await withTenantContext(ctx, async () => {
      const student = await loadTarget(ctx, studentId);
      await mirrorLocalMembership(central);
      await branchRepository.grantAccess(ctx.instituteId, central.member.id, [student.branchId], `user:${ctx.userId}`);
      if (!(await studentRepository.linkUser(ctx.instituteId, studentId, central.user.id))) {
        throw conflict('This student already has a sign-in.');
      }
      await recordAudit({
        instituteId: ctx.instituteId,
        actor: `user:${ctx.userId}`,
        action: 'STUDENT_SIGN_IN_GRANTED',
        resourceType: 'student',
        resourceId: studentId,
        ipAddress: ctx.ipAddress || null,
        userAgent: ctx.userAgent || null,
        metadata: { memberId: central.member.id, invited: central.needsActivation },
      });
    });
  } catch (err) {
    await centralTx(ctx, () => removeInstituteMember(ctx.instituteId, central.member.id));
    throw err;
  }

  await centralTx(ctx, () =>
    central.needsActivation
      ? createInvitation({
          instituteId: ctx.instituteId,
          userId: central.user.id,
          purpose: INVITATION_PURPOSE.STAFF,
          createdBy: `user:${ctx.userId}`,
        })
      : notifyAccessGranted({ instituteId: ctx.instituteId, userId: central.user.id }),
  );
  return { studentId, userId: central.user.id, invited: central.needsActivation };
};

/**
 * A copyable activation link for a student who has a sign-in but has not set a password yet. Staff share it
 * (WhatsApp, in class); the student opens it, sets a password and lands in the student app. A new link
 * replaces the previous one.
 */
export const studentInvitationLink = async (ctx, studentId) => {
  const student = await withTenantContext(ctx, () => studentRepository.findAccountTarget(ctx.instituteId, studentId));
  if (!student) throw new AppError('Student not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  if (!student.userId) {
    throw new AppError('Give the student a sign-in first.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  const open = await findOpenInvitation(ctx.instituteId, student.userId);
  const link =
    open &&
    (await issueInvitationLink(open.id, {
      actor: `user:${ctx.userId}`,
      instituteId: ctx.instituteId,
      ipAddress: ctx.ipAddress || null,
      userAgent: ctx.userAgent || null,
    }));
  if (!link) {
    throw new AppError('The student has already set a password and signs in on the student app.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  return link;
};
