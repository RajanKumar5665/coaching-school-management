import { queryRows } from '../../database/query.js';

class EntitlementRepository {
  /** Effective state per module: a catalogue COMING_SOON always wins over the institute's row. */
  async listForInstitute(instituteId) {
    return queryRows(
      `SELECT c.code AS "moduleCode", c.name, c.description, c.sort_order AS "sortOrder",
              c.catalog_state AS "catalogState",
              CASE WHEN c.catalog_state = 'COMING_SOON' THEN 'COMING_SOON'
                   ELSE COALESCE(e.state, c.default_state) END AS state,
              e.updated_at AS "updatedAt"
       FROM edu.module_catalog c
       LEFT JOIN edu.institute_module_entitlements e ON e.module_code = c.code AND e.institute_id = $1
       ORDER BY c.sort_order`,
      [instituteId],
    );
  }

  async listCatalog() {
    return queryRows(
      `SELECT code, name, catalog_state AS "catalogState", default_state AS "defaultState"
       FROM edu.module_catalog ORDER BY sort_order`,
    );
  }

  /** Upserts many states in one statement. */
  async upsertStates(instituteId, states, operatorId) {
    return queryRows(
      `INSERT INTO edu.institute_module_entitlements (institute_id, module_code, state, updated_by_operator_id)
       SELECT $1, s.module_code, s.state::edu.module_state, $3
       FROM jsonb_to_recordset($2::jsonb) AS s(module_code text, state text)
       ON CONFLICT (institute_id, module_code) DO UPDATE
         SET state = EXCLUDED.state, updated_by_operator_id = EXCLUDED.updated_by_operator_id, updated_at = now()
       RETURNING module_code AS "moduleCode", state`,
      [instituteId, JSON.stringify(states.map((s) => ({ module_code: s.moduleCode, state: s.state }))), operatorId],
    );
  }
}

export const entitlementRepository = new EntitlementRepository();
