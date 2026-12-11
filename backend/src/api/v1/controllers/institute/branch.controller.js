import { createBranch, listBranches, updateBranch } from '../../../../modules/branch/branch.service.js';
import { respond } from './context.js';

export const list = respond((ctx) => listBranches(ctx), { message: 'Branches retrieved.' });
export const create = respond((ctx, req) => createBranch(ctx, req.body), { status: 201, message: 'Branch created.' });
export const update = respond((ctx, req) => updateBranch(ctx, req.params.branchId, req.body), {
  message: 'Branch updated.',
});
