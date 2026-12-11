import { MODULES } from '../../shared/constants/app.constants.js';

// Modules whose tables exist in the tenant migration stream (tenant 0006) and whose services keep
// central work (memberships, plan limits, invitations) out of the tenant transaction, so they can run on a
// dedicated database. Later-phase modules are added here when their tables join migrations/tenant/.
export const DEDICATED_READY_MODULES = new Set([
  MODULES.ACADEMICS,
  MODULES.TEACHERS,
  MODULES.STUDENTS,
  MODULES.ADMISSIONS,
  MODULES.STUDENT_ATTENDANCE,
  MODULES.FEES,
  MODULES.STAFF_ATTENDANCE,
  // Phase 5: tenant 0011 (timetable, calendar) and 0012 (homework).
  MODULES.TIMETABLE,
  MODULES.ASSIGNMENTS,
  // Phase 7: tenant 0015 (exams, marks, results).
  MODULES.EXAMINATIONS,
  // Phase 8: tenant 0017 (issued documents, number series, history, marksheet numbers).
  MODULES.DOCUMENTS,
  // Phase 9: tenant 0018 (notices, student portal state, AI question generations).
  MODULES.NOTIFICATIONS,
  MODULES.AI_QUESTIONS,
]);
