import { withInstituteTransaction, withTenantContext } from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { branchRepository } from '../branch/branch.repository.js';
import { assertGrantableBranches, hasAllBranches } from '../branch/branch.service.js';
import { INVITATION_PURPOSE } from '../invitation/invitation.constants.js';
import { createInvitation, notifyAccessGranted } from '../invitation/invitation.service.js';
import { syncRolesToTenantStore } from '../tenant-database/tenant-database.service.js';
import { userRepository } from './user.repository.js';
import {
  addInstituteMember,
  findOrCreateInstituteUser,
  mirrorLocalMembership,
  removeInstituteMember,
  setMemberCustomPermissions,
  setMemberStatus,
} from './user.service.js';

/** Roles created from "Users & access". Teachers are created from the Teachers page (they need a profile). */
export const STAFF_ROLE_CODES = Object.freeze([
  ROLES.PRINCIPAL,
  ROLES.BRANCH_ADMIN,
  ROLES.ACCOUNTANT,
  ROLES.ADMISSION_STAFF,
]);
const LISTED_ROLE_CODES = [ROLES.INSTITUTE_OWNER, ...STAFF_ROLE_CODES, ROLES.TEACHER];
const ALL_BRANCHES = PERMISSIONS.INSTITUTE_ACCESS_ALL_BRANCHES;
const SELF_SERVICE = [PERMISSIONS.STAFF_ATTENDANCE_SELF_CHECKIN, PERMISSIONS.STAFF_ATTENDANCE_VIEW_OWN];

const notFound = () => new AppError('User not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const forbidden = (message) => new AppError(message, { statusCode: 403, code: ERROR_CODES.FORBIDDEN });

const centralTx = (ctx, fn) =>
  withInstituteTransaction({ instituteId: ctx.instituteId, actor: `user:${ctx.userId}`, userId: ctx.userId }, fn);

const audit = (ctx, action, memberId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'institute_member',
    resourceId: memberId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const customPermissionsOf = (row) => (Array.isArray(row.custom_permissions) ? row.custom_permissions : []);

const toUser = (row, branchIds) => ({
  memberId: row.member_id,
  userId: row.user_id,
  fullName: row.full_name,
  email: row.email,
  phone: row.phone,
  roleCode: row.role_code,
  roleName: row.role_name,
  status: row.status,
  activated: row.activated,
  allBranches: row.role_code === ROLES.INSTITUTE_OWNER || customPermissionsOf(row).includes(ALL_BRANCHES),
  branchIds,
});

/** Nobody hands out what they do not hold themselves (all-branch access, or a role's permissions). */
const assertCanGrant = (ctx, { allBranches, rolePermissions = [] }) => {
  if (allBranches && !hasAllBranches(ctx.permissions)) {
    throw forbidden('Only members with access to every branch can grant it.');
  }
  // Self-service permissions (own check-in, own records) are not management rights.
  const missing = rolePermissions.filter((p) => !SELF_SERVICE.includes(p) && !ctx.permissions.includes(p));
  if (missing.length > 0) throw forbidden('You cannot create a user with more permissions than you hold.');
};

/** Active members holding a permission (central store), e.g. who may be an admission counsellor. */
export const listMembersWithPermission = (ctx, permission) =>
  centralTx(ctx, () => userRepository.listMembersWithPermission(ctx.instituteId, permission));

/**
 * Staff directory. All-branch callers see everyone; others see only people who work in one of their branches.
 */
export const listStaffUsers = async (ctx) => {
  const rows = await centralTx(ctx, () => userRepository.listMembersByRoles(ctx.instituteId, LISTED_ROLE_CODES));
  const access = await withTenantContext(ctx, () => branchRepository.listAccess(ctx.instituteId));
  const users = rows.map((row) => toUser(row, access.get(row.member_id) ?? []));
  if (hasAllBranches(ctx.permissions)) return users;
  const mine = new Set(ctx.branches.map((b) => b.id));
  return users.filter((u) => !u.allBranches && u.branchIds.some((id) => mine.has(id)));
};

/**
 * Staged like teacher creation (central and tenant stores may be different databases):
 * 1. central: user + membership (all-branch access is a custom permission);
 * 2. tenant: role catalogue (dedicated), mirror, branch access, audit; on failure step 1 is undone;
 * 3. central: activation invitation or access notice.
 */
export const createStaffUser = async (
  ctx,
  { fullName, email = null, phone = null, roleCode, branchIds, allBranches },
) => {
  const central = await centralTx(ctx, async () => {
    const role = await userRepository.findRoleWithPermissions(roleCode);
    if (!role) {
      throw new AppError(`Role ${roleCode} is not configured.`, {
        statusCode: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        isOperational: false,
      });
    }
    assertCanGrant(ctx, { allBranches, rolePermissions: role.permissions });
    await assertGrantableBranchesCentral(ctx, branchIds);
    const { user, needsActivation } = await findOrCreateInstituteUser({ email, phone, fullName });
    const member = await addInstituteMember({
      instituteId: ctx.instituteId,
      userId: user.id,
      roleCode,
      customPermissions: allBranches ? [ALL_BRANCHES] : [],
    });
    return { user, member, needsActivation, role };
  });

  try {
    const { id, code, name, scope, description } = central.role;
    await syncRolesToTenantStore(ctx.instituteId, [{ id, code, name, scope, description }]);
    await withTenantContext(ctx, async () => {
      await assertGrantableBranches(ctx, branchIds);
      await mirrorLocalMembership(central);
      await branchRepository.grantAccess(ctx.instituteId, central.member.id, branchIds, `user:${ctx.userId}`);
      await audit(ctx, 'STAFF_USER_CREATED', central.member.id, {
        roleCode,
        branchIds,
        allBranches,
        invited: central.needsActivation,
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
  return getStaffUser(ctx, central.member.id);
};

// Branch ids are checked again in the tenant step (they live there); here only the cheap caller-side rule.
const assertGrantableBranchesCentral = async (ctx, branchIds) => {
  if (hasAllBranches(ctx.permissions)) return;
  const mine = new Set(ctx.branches.map((b) => b.id));
  if (branchIds.some((id) => !mine.has(id))) {
    throw new AppError('You do not have access to this branch.', {
      statusCode: 403,
      code: ERROR_CODES.BRANCH_ACCESS_DENIED,
    });
  }
};

export const getStaffUser = async (ctx, memberId) => {
  const users = await listStaffUsers(ctx);
  const found = users.find((u) => u.memberId === memberId);
  if (!found) throw notFound();
  return found;
};

/** Loads a member the caller may manage: listed role, not the owner, not themself, and visible to them. */
const requireManageable = async (ctx, memberId) => {
  if (memberId === ctx.memberId) throw forbidden('You cannot change your own access.');
  const row = await centralTx(ctx, () => userRepository.findMemberWithRole(ctx.instituteId, memberId));
  if (!row || !LISTED_ROLE_CODES.includes(row.role_code)) throw notFound();
  if (row.role_code === ROLES.INSTITUTE_OWNER) throw forbidden('The institute owner always has full access.');
  const visible = await listStaffUsers(ctx);
  if (!visible.some((u) => u.memberId === memberId)) throw notFound();
  return row;
};

/**
 * Replaces a member's branches. A restricted caller changes only rows for their own branches; access the
 * member has elsewhere is kept. allBranches (custom permission) is changed only by all-branch callers.
 */
export const setStaffAccess = async (ctx, memberId, { branchIds, allBranches }) => {
  const row = await requireManageable(ctx, memberId);
  const before = customPermissionsOf(row);
  const hadAll = before.includes(ALL_BRANCHES);
  const changeAll = allBranches !== undefined && allBranches !== hadAll;
  if (changeAll) assertCanGrant(ctx, { allBranches: true });
  await assertGrantableBranchesCentral(ctx, branchIds);

  const nextPermissions = changeAll
    ? allBranches
      ? [...before, ALL_BRANCHES]
      : before.filter((p) => p !== ALL_BRANCHES)
    : before;
  if (changeAll) await centralTx(ctx, () => setMemberCustomPermissions(ctx.instituteId, memberId, nextPermissions));

  try {
    await withTenantContext(ctx, async () => {
      await assertGrantableBranches(ctx, branchIds);
      const current = await branchRepository.listAccessForMember(ctx.instituteId, memberId);
      const manageable = hasAllBranches(ctx.permissions) ? null : new Set(ctx.branches.map((b) => b.id));
      const wanted = new Set(branchIds);
      const toRevoke = current.filter((id) => !wanted.has(id) && (!manageable || manageable.has(id)));
      const toGrant = branchIds.filter((id) => !current.includes(id));
      await branchRepository.revokeAccess(ctx.instituteId, memberId, toRevoke);
      await branchRepository.grantAccess(ctx.instituteId, memberId, toGrant, `user:${ctx.userId}`);
      if (changeAll) await setMemberCustomPermissions(ctx.instituteId, memberId, nextPermissions);
      await audit(ctx, 'STAFF_ACCESS_CHANGED', memberId, {
        granted: toGrant,
        revoked: toRevoke,
        allBranches: changeAll ? allBranches : undefined,
      });
    });
  } catch (err) {
    if (changeAll) await centralTx(ctx, () => setMemberCustomPermissions(ctx.instituteId, memberId, before));
    throw err;
  }
  return getStaffUser(ctx, memberId);
};

/** Activates or deactivates a non-teacher staff account (teachers change status from the Teachers page). */
export const setStaffStatus = async (ctx, memberId, { status }) => {
  const row = await requireManageable(ctx, memberId);
  if (!STAFF_ROLE_CODES.includes(row.role_code)) {
    throw new AppError('Change a teacher’s status from the Teachers page.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  if (row.status === status) return getStaffUser(ctx, memberId);
  await centralTx(ctx, () => setMemberStatus(ctx.instituteId, memberId, status));
  try {
    await withTenantContext(ctx, async () => {
      await setMemberStatus(ctx.instituteId, memberId, status);
      await audit(ctx, 'STAFF_STATUS_CHANGED', memberId, { from: row.status, to: status });
    });
  } catch (err) {
    await centralTx(ctx, () => setMemberStatus(ctx.instituteId, memberId, row.status));
    throw err;
  }
  return getStaffUser(ctx, memberId);
};
