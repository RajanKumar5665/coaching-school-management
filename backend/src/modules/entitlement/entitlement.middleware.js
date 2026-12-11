import { ERROR_CODES, MODULE_STATES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { DEDICATED_READY_MODULES } from './entitlement.constants.js';

/**
 * Blocks direct API calls to a module the institute is not entitled to (SRS FR18).
 * Module states are loaded once per request by resolveInstituteContext.
 */
export const requireModule = (moduleCode) => (req, res, next) => {
  // Tables for these modules are not in the tenant migration stream yet, so a dedicated database cannot
  // serve them. Block instead of querying missing tables (ARCHITECTURE §3, migration rules).
  if (req.instituteContext?.databaseMode === 'DEDICATED' && !DEDICATED_READY_MODULES.has(moduleCode)) {
    return next(
      new AppError('This module is not yet available for institutes on a dedicated database.', {
        statusCode: 503,
        code: ERROR_CODES.TENANT_SCHEMA_INCOMPATIBLE,
        details: { module: moduleCode },
      }),
    );
  }
  const state = req.instituteContext?.modules?.[moduleCode];
  if (state !== MODULE_STATES.ENABLED) {
    return next(
      new AppError(
        state === MODULE_STATES.COMING_SOON
          ? 'This module is coming soon.'
          : 'This module is not enabled for your institute.',
        {
          statusCode: 403,
          code: ERROR_CODES.MODULE_DISABLED,
          details: { module: moduleCode, state: state ?? 'DISABLED' },
        },
      ),
    );
  }
  return next();
};
