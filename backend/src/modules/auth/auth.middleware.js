import { ERROR_CODES, PORTAL_AUDIENCES, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { createAuthenticateMiddleware } from '../../shared/middlewares/authenticate.middleware.js';
import { resolveBranchAccess } from '../branch/branch.service.js';
import { loadTenantActor, resolveMembershipAndPermissions } from './auth.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const requireInstituteAuth = createAuthenticateMiddleware({
  audience: PORTAL_AUDIENCES.INSTITUTE,
  loadActor: loadTenantActor,
});

export const requireStudentAuth = createAuthenticateMiddleware({
  audience: [PORTAL_AUDIENCES.STUDENT, PORTAL_AUDIENCES.PARENT],
  loadActor: loadTenantActor,
});

export const requireTenantAuth = createAuthenticateMiddleware({
  audience: [PORTAL_AUDIENCES.INSTITUTE, PORTAL_AUDIENCES.STUDENT, PORTAL_AUDIENCES.PARENT],
  loadActor: loadTenantActor,
});

export const resolveInstituteContext = async (req, res, next) => {
  try {
    const instituteId = req.validated?.headers?.['x-institute-id'] || req.headers['x-institute-id'];
    if (!instituteId) {
      throw new AppError('Institute header (X-Institute-Id) is required.', {
        statusCode: 400,
        code: ERROR_CODES.TENANT_REQUIRED,
      });
    }

    // Optional X-Branch-Id narrows the request to one branch; it must be one the member may access.
    const requestedBranchId = req.headers['x-branch-id'] || null;
    if (requestedBranchId && !UUID_REGEX.test(requestedBranchId)) {
      throw new AppError('X-Branch-Id must be a branch id.', { statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
    }

    const membership = await resolveMembershipAndPermissions({
      instituteId,
      userId: req.auth.actorId,
    });
    const branchAccess = await resolveBranchAccess({
      instituteId: membership.instituteId,
      memberId: membership.memberId,
      userId: req.auth.actorId,
      permissions: membership.permissions,
      requestedBranchId,
    });
    req.instituteContext = { ...membership, ...branchAccess };
    return next();
  } catch (err) {
    return next(err);
  }
};

/** Student and parent accounts use their own portal; the staff portal refuses them whatever token they hold. */
export const requireStaffMember = (req, res, next) => {
  const role = req.instituteContext?.roleCode;
  if (role === ROLES.STUDENT || role === ROLES.PARENT) {
    return next(new AppError('This portal is for institute staff.', { statusCode: 403, code: ERROR_CODES.FORBIDDEN }));
  }
  return next();
};

/** The student portal: only members whose role is STUDENT. */
export const requireStudentMember = (req, res, next) => {
  if (req.instituteContext?.roleCode !== ROLES.STUDENT) {
    return next(new AppError('This portal is for students.', { statusCode: 403, code: ERROR_CODES.FORBIDDEN }));
  }
  return next();
};

export const requirePermission = (permissionCode) => (req, res, next) => {
  const perms = req.instituteContext?.permissions || [];
  if (!perms.includes(permissionCode)) {
    return next(
      new AppError('You do not have permission to perform this action.', {
        statusCode: 403,
        code: ERROR_CODES.FORBIDDEN,
      }),
    );
  }
  return next();
};

export const requireAnyPermission =
  (...permissionCodes) =>
  (req, res, next) => {
    const perms = req.instituteContext?.permissions || [];
    if (!permissionCodes.some((code) => perms.includes(code))) {
      return next(
        new AppError('You do not have permission to perform this action.', {
          statusCode: 403,
          code: ERROR_CODES.FORBIDDEN,
        }),
      );
    }
    return next();
  };
