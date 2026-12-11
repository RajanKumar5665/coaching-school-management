import { getInstitutePool } from '../../database/database-manager.js';
import {
  NO_BRANCH_SCOPE,
  withDetachedRoutedTransaction,
  withOperatorTransaction,
  withPoolTransaction,
  withTenantContext,
} from '../../database/transaction.js';
import { ERROR_CODES, PERMISSIONS } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { branchRepository } from './branch.repository.js';

export const BRANCH_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE' });

const notFound = () => new AppError('Branch not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
const denied = () =>
  new AppError('You do not have access to this branch.', { statusCode: 403, code: ERROR_CODES.BRANCH_ACCESS_DENIED });
const stale = () =>
  new AppError('This branch changed since you loaded it. Reload and try again.', {
    statusCode: 409,
    code: ERROR_CODES.STALE_RESOURCE,
  });

const summary = (b) => ({
  id: b.id,
  code: b.code,
  name: b.name,
  branchType: b.branchType,
  status: b.status,
  isDefault: b.isDefault,
});

export const hasAllBranches = (permissions) => permissions.includes(PERMISSIONS.INSTITUTE_ACCESS_ALL_BRANCHES);

/**
 * Per request: which branches the member may work in, and the branch scope for tenant transactions.
 * - All-branch members (owners) see every branch, including inactive ones.
 * - Others see the ACTIVE branches they were granted.
 * - X-Branch-Id narrows the request to one accessible branch (403 otherwise).
 * - writeBranchId is where new standalone records (standards, students, ...) go: the selected branch, else
 *   the default branch if accessible, else the first accessible one.
 */
export const resolveBranchAccess = async ({ instituteId, memberId, userId, permissions, requestedBranchId }) => {
  const { branches, granted } = await withDetachedRoutedTransaction(instituteId, `user:${userId}`, async () => ({
    branches: await branchRepository.list(instituteId),
    granted: await branchRepository.listAccessForMember(instituteId, memberId),
  }));

  const all = hasAllBranches(permissions);
  const grantedSet = new Set(granted);
  const accessible = all ? branches : branches.filter((b) => grantedSet.has(b.id) && b.status === BRANCH_STATUS.ACTIVE);

  let selected = null;
  if (requestedBranchId) {
    selected = accessible.find((b) => b.id === requestedBranchId);
    if (!selected) throw denied();
  }

  let branchScope;
  if (selected) branchScope = selected.id;
  else if (all) branchScope = '*';
  else if (accessible.length > 0) branchScope = accessible.map((b) => b.id).join(',');
  else branchScope = NO_BRANCH_SCOPE;

  const writable = accessible.filter((b) => b.status === BRANCH_STATUS.ACTIVE);
  // An inactive selected branch takes no new records (the scope then refuses inserts elsewhere).
  const write = selected
    ? writable.find((b) => b.id === selected.id)
    : (writable.find((b) => b.isDefault) ?? writable[0] ?? null);

  return {
    allBranches: all,
    branches: accessible.map(summary),
    selectedBranchId: selected?.id ?? null,
    branchScope,
    writeBranchId: write?.id ?? '',
  };
};

const audit = (ctx, action, resourceId, metadata = {}) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action,
    resourceType: 'branch',
    resourceId,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const assertAllBranches = (ctx) => {
  if (!hasAllBranches(ctx.permissions)) {
    throw new AppError('Only members with access to every branch can add branches.', {
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  }
};

/** Branches the caller can see (with full details). */
export const listBranches = async (ctx) =>
  withTenantContext(ctx, async () => {
    const visible = new Set(ctx.branches.map((b) => b.id));
    return (await branchRepository.list(ctx.instituteId)).filter((b) => visible.has(b.id));
  });

export const createBranch = async (ctx, payload) => {
  assertAllBranches(ctx);
  return withTenantContext(ctx, async () => {
    const branch = await branchRepository.create(ctx.instituteId, payload);
    await audit(ctx, 'BRANCH_CREATED', branch.id, { code: branch.code, name: branch.name });
    return branch;
  });
};

const assertDefaultStaysActive = (branch, changes) => {
  if (branch.isDefault && changes.status === BRANCH_STATUS.INACTIVE) {
    throw new AppError('The default branch cannot be deactivated.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
};

/** Members may edit only branches they can access; deactivating needs every-branch access. */
export const updateBranch = async (ctx, branchId, { version, ...changes }) =>
  withTenantContext(ctx, async () => {
    if (!ctx.branches.some((b) => b.id === branchId)) throw notFound();
    if (changes.status !== undefined) assertAllBranches(ctx);
    const branch = await branchRepository.findById(ctx.instituteId, branchId);
    if (!branch) throw notFound();
    assertDefaultStaysActive(branch, changes);
    const updated = await branchRepository.update(ctx.instituteId, branchId, changes, version);
    if (!updated) throw stale();
    await audit(ctx, 'BRANCH_UPDATED', branchId, { fields: Object.keys(changes) });
    return updated;
  });

/** Branch ids the caller may hand out to other members (all-branch members: any existing branch). */
export const assertGrantableBranches = async (ctx, branchIds) => {
  const branches = await branchRepository.list(ctx.instituteId);
  const known = new Set(branches.map((b) => b.id));
  const mine = new Set(ctx.branches.map((b) => b.id));
  for (const id of branchIds) {
    if (!known.has(id)) throw notFound();
    if (!hasAllBranches(ctx.permissions) && !mine.has(id)) throw denied();
  }
};

// Operator (vendor console). Branch rows live in the institute's tenant store; the audit entry is central.
// operator: { actorId, ipAddress, userAgent }

const operatorTx = async (instituteId, operator, fn) =>
  withPoolTransaction(await getInstitutePool(instituteId), { actor: `operator:${operator.actorId}` }, fn);

const operatorAudit = (instituteId, operator, action, branch, metadata) =>
  withOperatorTransaction(
    () =>
      recordAudit({
        instituteId,
        actor: `operator:${operator.actorId}`,
        action,
        resourceType: 'branch',
        resourceId: branch.id,
        ipAddress: operator.ipAddress ?? null,
        userAgent: operator.userAgent ?? null,
        metadata,
      }),
    { actor: `operator:${operator.actorId}`, reason: 'audit institute branch change' },
  );

export const operatorListBranches = async (instituteId, operator) =>
  operatorTx(instituteId, operator, () => branchRepository.list(instituteId));

export const operatorCreateBranch = async (instituteId, operator, payload) => {
  const branch = await operatorTx(instituteId, operator, () => branchRepository.create(instituteId, payload));
  await operatorAudit(instituteId, operator, 'BRANCH_CREATED', branch, { code: branch.code, name: branch.name });
  return branch;
};

export const operatorUpdateBranch = async (instituteId, operator, branchId, { version, ...changes }) => {
  const updated = await operatorTx(instituteId, operator, async () => {
    const branch = await branchRepository.findById(instituteId, branchId);
    if (!branch) throw notFound();
    assertDefaultStaysActive(branch, changes);
    const result = await branchRepository.update(instituteId, branchId, changes, version);
    if (!result) throw stale();
    return result;
  });
  await operatorAudit(instituteId, operator, 'BRANCH_UPDATED', updated, { fields: Object.keys(changes) });
  return updated;
};
