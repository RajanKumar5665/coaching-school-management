# Entitlement Module

## Purpose

Module catalogue and per-institute module states (ENABLED / DISABLED / COMING_SOON), enforced server-side on every institute route group (SRS FR18).

## Exports

- `loadModuleStates(instituteId)` - used by auth when resolving the institute context.
- `initializeInstituteModules(instituteId, enabledModules, operatorId)` - inside the provisioning transaction.
- `setInstituteModules`, `listModulesForOperator` - operator endpoints.
- `requireModule(code)` (middleware) - returns 403 `MODULE_DISABLED`.

## Notes

A catalogue COMING_SOON always wins over an institute row. Modules usable on dedicated databases are listed in `entitlement.constants.js` (`timetable` and `assignments` joined in Phase 5). Entitlements are central (main database) even for dedicated institutes.
