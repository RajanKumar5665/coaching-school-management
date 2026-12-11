import { withTenantContext } from '../../database/transaction.js';
import { INSTITUTE_TYPES, MODULES, MODULE_STATES, PERMISSIONS as P } from '../../shared/constants/app.constants.js';
import { todayInIndia } from '../../shared/utils/date.util.js';
import { countPendingAdmissions } from '../admission/admission.service.js';
import { enquirySummary } from '../admission/enquiry.service.js';
import { summarizeAttendanceToday } from '../attendance/attendance.service.js';
import { listUpcomingEvents } from '../calendar/calendar.service.js';
import { getFeeSummary } from '../fee/fee.service.js';
import { homeworkSummary } from '../homework/homework.service.js';
import { getSetupChecklist } from '../institution/onboarding.service.js';
import { countVisibleStudents } from '../student/student.service.js';
import { summarizeTeachers } from '../teacher/teacher.service.js';
import { listMyPeriodsToday } from '../timetable/timetable.service.js';
import { dashboardRepository as repo } from './dashboard.repository.js';

const isSchool = (ctx) => ctx.instituteType === INSTITUTE_TYPES.SCHOOL;

/**
 * Role-adaptive dashboard (IMPLEMENTATION_PLAN Phase 3, AI_RULES §7): a block is computed and returned
 * only when the caller holds its permission (blocks without anyOf are for every member) AND the module is
 * enabled. Unauthorised blocks are absent
 * from the response, never sent as zero.
 */
const BLOCKS = [
  {
    key: 'students',
    module: MODULES.STUDENTS,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.ACADEMIC_VIEW_ASSIGNED_CLASSES],
    load: async (ctx) => ({ active: await countVisibleStudents(ctx) }),
  },
  { key: 'teachers', module: MODULES.TEACHERS, anyOf: [P.INSTITUTE_MANAGE_TEACHERS], load: summarizeTeachers },
  {
    key: 'admissions',
    module: MODULES.ADMISSIONS,
    anyOf: [P.INSTITUTE_MANAGE_ADMISSIONS],
    // Pending admission requests plus the enquiry pipeline: open leads and follow-ups due today or overdue.
    load: async (ctx) => ({ pending: await countPendingAdmissions(ctx), enquiries: await enquirySummary(ctx) }),
  },
  {
    key: 'attendanceToday',
    module: MODULES.STUDENT_ATTENDANCE,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.ACADEMIC_MARK_STUDENT_ATTENDANCE],
    load: summarizeAttendanceToday,
  },
  {
    key: 'feesThisMonth',
    module: MODULES.FEES,
    anyOf: [P.INSTITUTE_VIEW_FINANCIAL_REPORTS],
    load: (ctx) => {
      const today = todayInIndia();
      return getFeeSummary(ctx, { from: `${today.slice(0, 7)}-01`, to: today });
    },
  },
  // Phase 4 (Super Admin and Principal dashboards): setup progress, trends, distributions and work lists.
  {
    key: 'setup',
    anyOf: [P.INSTITUTE_MANAGE_PROFILE],
    load: async (ctx) => {
      const { items, requiredTotal, requiredDone, complete } = await getSetupChecklist(ctx);
      return { requiredTotal, requiredDone, complete, pending: items.filter((i) => i.required && !i.done) };
    },
  },
  {
    key: 'session',
    module: MODULES.ACADEMICS,
    anyOf: [P.INSTITUTE_MANAGE_ACADEMICS, P.INSTITUTE_MANAGE_STUDENTS, P.ACADEMIC_VIEW_ASSIGNED_CLASSES],
    load: () => repo.currentSession(),
  },
  {
    key: 'admissionTrend',
    module: MODULES.STUDENTS,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.INSTITUTE_MANAGE_ADMISSIONS],
    load: () => repo.admissionTrend(todayInIndia()),
  },
  {
    key: 'strength',
    module: MODULES.STUDENTS,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.INSTITUTE_VIEW_STUDENTS],
    load: (ctx) => repo.strength(isSchool(ctx)),
  },
  {
    key: 'branchStrength',
    module: MODULES.STUDENTS,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.INSTITUTE_VIEW_STUDENTS],
    // Only with "All branches" selected and more than one branch to compare.
    when: (ctx) => !ctx.selectedBranchId && (ctx.branches?.length ?? 0) > 1,
    load: () => repo.branchStrength(),
  },
  {
    key: 'attendanceTrend',
    module: MODULES.STUDENT_ATTENDANCE,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS],
    load: () => repo.attendanceTrend(todayInIndia()),
  },
  {
    key: 'groupAttendanceToday',
    module: MODULES.STUDENT_ATTENDANCE,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS],
    load: (ctx) => repo.groupAttendanceToday(todayInIndia(), isSchool(ctx)),
  },
  {
    key: 'staffToday',
    module: MODULES.STAFF_ATTENDANCE,
    anyOf: [P.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS, P.INSTITUTE_APPROVE_STAFF_CORRECTIONS],
    load: () => repo.staffAttendanceToday(todayInIndia()),
  },
  {
    key: 'collectionTrend',
    module: MODULES.FEES,
    anyOf: [P.INSTITUTE_VIEW_FINANCIAL_REPORTS],
    load: () => repo.collectionTrend(todayInIndia()),
  },
  {
    key: 'overdueInvoices',
    module: MODULES.FEES,
    anyOf: [P.INSTITUTE_MANAGE_FEES, P.INSTITUTE_VIEW_FINANCIAL_REPORTS],
    load: () => repo.overdueInvoices(todayInIndia()),
  },
  {
    key: 'recentAdmissions',
    module: MODULES.STUDENTS,
    anyOf: [P.INSTITUTE_MANAGE_STUDENTS, P.INSTITUTE_MANAGE_ADMISSIONS],
    load: () => repo.recentAdmissions(),
  },
  {
    key: 'pendingAdmissions',
    module: MODULES.ADMISSIONS,
    anyOf: [P.INSTITUTE_MANAGE_ADMISSIONS],
    load: () => repo.pendingAdmissionRequests(),
  },
  // Phase 5: the teacher's periods today, and the academic calendar for everyone.
  {
    key: 'myPeriodsToday',
    module: MODULES.TIMETABLE,
    anyOf: [P.ACADEMIC_VIEW_ASSIGNED_CLASSES, P.ACADEMIC_MARK_STUDENT_ATTENDANCE],
    when: (ctx) => ctx.roleCode === 'TEACHER',
    load: listMyPeriodsToday,
  },
  {
    key: 'upcomingEvents',
    module: MODULES.TIMETABLE,
    load: (ctx) => listUpcomingEvents(ctx, 30),
  },
  // Homework: a teacher's own homework, or every homework for academic managers.
  {
    key: 'homework',
    module: MODULES.ASSIGNMENTS,
    anyOf: [P.INSTITUTE_MANAGE_ACADEMICS, P.ACADEMIC_MANAGE_ASSIGNMENTS],
    load: homeworkSummary,
  },
  {
    key: 'recentActivity',
    anyOf: [P.INSTITUTE_MANAGE_USERS],
    load: () => repo.recentActivity(),
  },
];

export const getInstituteDashboard = (ctx) =>
  withTenantContext(ctx, async () => {
    const blocks = {};
    for (const block of BLOCKS) {
      // No anyOf: every member of the institute (e.g. the academic calendar).
      const allowed = !block.anyOf || block.anyOf.some((code) => ctx.permissions.includes(code));
      const moduleOn = !block.module || ctx.modules?.[block.module] === MODULE_STATES.ENABLED;
      if (allowed && moduleOn && (!block.when || block.when(ctx))) {
        blocks[block.key] = await block.load(ctx);
      }
    }
    return { blocks };
  });
