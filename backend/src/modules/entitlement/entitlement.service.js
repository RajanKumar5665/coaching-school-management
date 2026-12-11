import { withOperatorTransaction } from '../../database/transaction.js';
import { ERROR_CODES, MODULE_STATES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { entitlementRepository } from './entitlement.repository.js';

/** Map moduleCode -> effective state. Call inside an institute or operator transaction. */
export const loadModuleStates = async (instituteId) => {
  const rows = await entitlementRepository.listForInstitute(instituteId);
  return Object.fromEntries(rows.map((r) => [r.moduleCode, r.state]));
};

export const listInstituteModules = (instituteId) => entitlementRepository.listForInstitute(instituteId);

/**
 * Writes initial states inside the provisioning transaction. enabledModules (optional) lists the
 * modules to switch on; every other available module is DISABLED. Without a list, catalogue defaults apply.
 */
/**
 * Initial module states of a new institute. strict (an operator's own list): a COMING_SOON module is an
 * error. Not strict (a plan's list): such modules simply stay COMING_SOON until they are released.
 */
export const initializeInstituteModules = async (instituteId, enabledModules, operatorId, { strict = true } = {}) => {
  const catalog = await entitlementRepository.listCatalog();
  if (enabledModules && strict) {
    const comingSoon = enabledModules.filter(
      (code) => catalog.find((c) => c.code === code)?.catalogState === MODULE_STATES.COMING_SOON,
    );
    if (comingSoon.length > 0) {
      throw new AppError(`Not yet available: ${comingSoon.join(', ')}.`, {
        statusCode: 409,
        code: ERROR_CODES.MODULE_DISABLED,
      });
    }
  }
  const states = catalog.map((c) => ({
    moduleCode: c.code,
    state:
      c.catalogState === MODULE_STATES.COMING_SOON
        ? MODULE_STATES.COMING_SOON
        : enabledModules
          ? enabledModules.includes(c.code)
            ? MODULE_STATES.ENABLED
            : MODULE_STATES.DISABLED
          : c.defaultState,
  }));
  await entitlementRepository.upsertStates(instituteId, states, operatorId);
};

/** Operator change of ENABLED/DISABLED states. COMING_SOON modules cannot be switched on. */
export const setInstituteModules = async (instituteId, { modules }, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const current = await entitlementRepository.listForInstitute(instituteId);
      const byCode = new Map(current.map((m) => [m.moduleCode, m]));
      for (const change of modules) {
        if (byCode.get(change.moduleCode)?.catalogState === MODULE_STATES.COMING_SOON) {
          throw new AppError(`Module ${change.moduleCode} is not yet available.`, {
            statusCode: 409,
            code: ERROR_CODES.MODULE_DISABLED,
          });
        }
      }
      await entitlementRepository.upsertStates(instituteId, modules, actorId);
      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'INSTITUTE_MODULES_CHANGED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress,
        userAgent,
        metadata: {
          changes: modules.map((m) => ({
            moduleCode: m.moduleCode,
            from: byCode.get(m.moduleCode)?.state ?? null,
            to: m.state,
          })),
        },
      });
      return entitlementRepository.listForInstitute(instituteId);
    },
    { actor: `operator:${actorId}`, reason: 'change institute module entitlements' },
  );

export const listModulesForOperator = (instituteId, { actorId }) =>
  withOperatorTransaction(() => entitlementRepository.listForInstitute(instituteId), {
    actor: `operator:${actorId}`,
    reason: 'view institute module entitlements',
  });

/** The module catalogue (code, name, state), for choosing modules while onboarding an institute. */
export const listModuleCatalog = () =>
  withOperatorTransaction(() => entitlementRepository.listCatalog(), {
    actor: 'system:module-catalog',
    reason: 'list module catalogue',
  });
