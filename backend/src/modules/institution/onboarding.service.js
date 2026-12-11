import { queryOne } from '../../database/query.js';
import {
  readCentral,
  withAllBranches,
  withDetachedRoutedTransaction,
  withOperatorTransaction,
  withTenantContext,
} from '../../database/transaction.js';
import { ERROR_CODES, INSTITUTE_TYPES, MODULES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { documentTypesFor } from './institution.constants.js';
import { institutionRepository } from './institution.repository.js';
import { ONBOARDING_ITEMS } from './onboarding.constants.js';

// Central facts (main database). Runs as edu_app inside the institute (own rows only; integrations expose
// channel and status columns only) or as edu_operator from the vendor console.
const centralFacts = (instituteId) =>
  queryOne(
    `SELECT
       EXISTS (SELECT 1 FROM edu.institute_members m
                 JOIN edu.roles r ON r.id = m.role_id
                 JOIN edu.users u ON u.id = m.user_id
                WHERE m.institute_id = $1 AND r.code = 'INSTITUTE_OWNER' AND m.status = 'ACTIVE'
                  AND m.deleted_at IS NULL AND u.last_login_at IS NOT NULL) AS owner_signed_in,
       (SELECT COALESCE(array_agg(module_code), '{}') FROM edu.institute_module_entitlements
         WHERE institute_id = $1 AND state = 'ENABLED') AS enabled_modules,
       (SELECT COALESCE(array_agg(channel::text), '{}') FROM edu.institute_integrations
         WHERE institute_id = $1 AND status = 'ACTIVE') AS active_channels,
       (SELECT COALESCE(jsonb_object_agg(item_code, is_required), '{}') FROM edu.onboarding_requirements
         WHERE institute_id = $1) AS requirements`,
    [instituteId],
  );

// Tenant facts: institute-wide (every branch), whatever branch the caller has selected.
const tenantFacts = async (instituteId) => ({
  ...(await institutionRepository.setupFacts(instituteId)),
  profile: await institutionRepository.findProfile(instituteId),
});

const profileDone = (profile, type) =>
  Boolean(
    profile?.address &&
    profile.contactPhone &&
    profile.contactEmail &&
    profile.logoContentType &&
    (type !== INSTITUTE_TYPES.SCHOOL || profile.affiliationBoard),
  );

/** Pure: the checklist from the gathered facts. */
export const evaluateChecklist = (type, tenant, central) => {
  const documents = documentTypesFor(type);
  const done = {
    PROFILE: profileDone(tenant.profile, type),
    BRANCHES: tenant.active_branches > 0 && tenant.incomplete_branches === 0,
    SUPER_ADMIN: central.owner_signed_in,
    ACADEMIC_SESSION: tenant.current_sessions > 0,
    MODULES: [MODULES.STUDENTS, MODULES.ACADEMICS].every((m) => central.enabled_modules.includes(m)),
    MASTER_DATA: type === INSTITUTE_TYPES.SCHOOL ? tenant.sections > 0 : tenant.batches > 0,
    SIGNATURES: tenant.signatures > 0 && tenant.stamps > 0,
    DOCUMENT_SETTINGS: documents.every((d) => tenant.configured_documents.includes(d)),
    INTEGRATIONS: ['WHATSAPP', 'SMS', 'EMAIL'].some((c) => central.active_channels.includes(c)),
  };
  const items = ONBOARDING_ITEMS.map((item) => ({
    code: item.code,
    title: item.title,
    hint: item.hint,
    page: item.page,
    completedBy: item.owner ?? 'INSTITUTE',
    required: central.requirements[item.code] ?? item.required,
    requiredByDefault: item.required,
    done: done[item.code],
  }));
  const required = items.filter((i) => i.required);
  return {
    items,
    requiredTotal: required.length,
    requiredDone: required.filter((i) => i.done).length,
    complete: required.every((i) => i.done),
  };
};

/** Institute portal (and the Super Admin dashboard). */
export const getSetupChecklist = (ctx) =>
  withTenantContext(ctx, async () => {
    const tenant = await withAllBranches(() => tenantFacts(ctx.instituteId));
    const central = await readCentral(ctx.instituteId, () => centralFacts(ctx.instituteId));
    return evaluateChecklist(ctx.instituteType, tenant, central);
  });

// Vendor console ---------------------------------------------------------------------------------

const operatorActor = (operator) => `operator:${operator.actorId}`;
const notFound = () => new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });

export const operatorGetChecklist = async (instituteId, operator) => {
  const central = await withOperatorTransaction(
    async () => {
      const institute = await queryOne(`SELECT type FROM edu.institutes WHERE id = $1 AND deleted_at IS NULL`, [
        instituteId,
      ]);
      if (!institute) throw notFound();
      return { type: institute.type, facts: await centralFacts(instituteId) };
    },
    { actor: operatorActor(operator), reason: 'view institute setup checklist' },
  );
  // Tenant facts are read as the institute (RLS-bound) on its own store, never with operator rights.
  const tenant = await withDetachedRoutedTransaction(instituteId, operatorActor(operator), () =>
    tenantFacts(instituteId),
  );
  return evaluateChecklist(central.type, tenant, central.facts);
};

export const operatorSetRequirements = async (instituteId, operator, { requirements }) => {
  await withOperatorTransaction(
    async () => {
      const exists = await queryOne(`SELECT 1 FROM edu.institutes WHERE id = $1 AND deleted_at IS NULL`, [instituteId]);
      if (!exists) throw notFound();
      await queryOne(
        `INSERT INTO edu.onboarding_requirements (institute_id, item_code, is_required, updated_by)
         SELECT $1, r.item_code, r.is_required, $3
           FROM jsonb_to_recordset($2::jsonb) AS r(item_code text, is_required boolean)
         ON CONFLICT (institute_id, item_code)
         DO UPDATE SET is_required = EXCLUDED.is_required, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [
          instituteId,
          JSON.stringify(requirements.map((r) => ({ item_code: r.itemCode, is_required: r.isRequired }))),
          operatorActor(operator),
        ],
      );
      await recordAudit({
        instituteId,
        actor: operatorActor(operator),
        action: 'ONBOARDING_REQUIREMENTS_CHANGED',
        resourceType: 'institute',
        resourceId: instituteId,
        ipAddress: operator.ipAddress ?? null,
        userAgent: operator.userAgent ?? null,
        metadata: { requirements },
      });
    },
    { actor: operatorActor(operator), reason: 'set institute setup requirements' },
  );
  return operatorGetChecklist(instituteId, operator);
};
