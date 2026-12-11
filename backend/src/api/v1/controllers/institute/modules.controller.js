import { respond } from './context.js';

// Module states were already loaded for this request by resolveInstituteContext.
export const listMine = respond((ctx, req) => req.instituteContext.modules, { message: 'Modules retrieved.' });
