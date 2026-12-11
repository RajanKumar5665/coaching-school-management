import { pathToFileURL } from 'node:url';

import bcrypt from 'bcryptjs';
import pg from 'pg';

import { env } from '../config/env.js';
import { PERMISSIONS, ROLES } from '../shared/constants/app.constants.js';
import { logger } from '../shared/logger/logger.js';

const ROLE_DEFINITIONS = [
  {
    code: ROLES.OPERATOR,
    name: 'Platform Operator',
    scope: 'PLATFORM',
    description: 'Super admin controlling the SaaS platform.',
  },
  {
    code: ROLES.INSTITUTE_OWNER,
    name: 'Institute Owner',
    scope: 'INSTITUTE',
    description: 'Owner managing a single assigned institute.',
  },
  {
    code: ROLES.PRINCIPAL,
    name: 'Principal',
    scope: 'INSTITUTE',
    description: 'Runs academics, students and staff in the branches assigned to them.',
  },
  {
    code: ROLES.BRANCH_ADMIN,
    name: 'Branch Admin',
    scope: 'INSTITUTE',
    description: 'Day-to-day administration, including fees, of the branches assigned to them.',
  },
  {
    code: ROLES.ACCOUNTANT,
    name: 'Accountant',
    scope: 'INSTITUTE',
    description: 'Fees, payments and financial reports for the branches assigned to them.',
  },
  {
    code: ROLES.ADMISSION_STAFF,
    name: 'Admission Staff',
    scope: 'INSTITUTE',
    description: 'Handles admission requests and enquiries for the branches assigned to them.',
  },
  {
    code: ROLES.TEACHER,
    name: 'Teacher',
    scope: 'INSTITUTE',
    description: 'Faculty member working under an institute owner.',
  },
  {
    code: ROLES.STUDENT,
    name: 'Student',
    scope: 'INSTITUTE',
    description: 'Enrolled student accessing the mobile app.',
  },
  { code: ROLES.PARENT, name: 'Parent', scope: 'INSTITUTE', description: 'Guardian linked to student accounts.' },
];

const PERMISSION_DEFINITIONS = Object.entries(PERMISSIONS).map(([, code]) => {
  const [module] = code.split(':');
  return { code, module, description: code };
});

// Branch-level leadership; which branches they see comes from member_branch_access.
const PRINCIPAL_PERMISSIONS = [
  PERMISSIONS.INSTITUTE_MANAGE_STUDENTS,
  PERMISSIONS.INSTITUTE_VIEW_STUDENTS,
  PERMISSIONS.INSTITUTE_MANAGE_ACADEMICS,
  PERMISSIONS.INSTITUTE_MANAGE_TEACHERS,
  PERMISSIONS.INSTITUTE_MANAGE_ADMISSIONS,
  PERMISSIONS.INSTITUTE_VIEW_FINANCIAL_REPORTS,
  PERMISSIONS.ACADEMIC_VIEW_ASSIGNED_CLASSES,
  PERMISSIONS.ACADEMIC_MARK_STUDENT_ATTENDANCE,
  PERMISSIONS.STAFF_ATTENDANCE_SELF_CHECKIN,
  PERMISSIONS.STAFF_ATTENDANCE_VIEW_OWN,
  PERMISSIONS.DOCUMENTS_ISSUE,
  PERMISSIONS.DOCUMENTS_APPROVE,
  PERMISSIONS.INSTITUTE_MANAGE_NOTIFICATIONS,
  PERMISSIONS.ACADEMIC_SEND_CLASS_ANNOUNCEMENTS,
];

const ROLE_PERMISSION_MAP = {
  [ROLES.OPERATOR]: Object.values(PERMISSIONS),
  [ROLES.INSTITUTE_OWNER]: [
    PERMISSIONS.INSTITUTE_MANAGE_PROFILE,
    PERMISSIONS.INSTITUTE_MANAGE_TEACHERS,
    PERMISSIONS.INSTITUTE_MANAGE_STUDENTS,
    PERMISSIONS.INSTITUTE_MANAGE_ACADEMICS,
    PERMISSIONS.INSTITUTE_MANAGE_FEES,
    PERMISSIONS.INSTITUTE_MANAGE_ADMISSIONS,
    PERMISSIONS.INSTITUTE_MANAGE_WEBSITE,
    PERMISSIONS.INSTITUTE_MANAGE_NOTIFICATIONS,
    PERMISSIONS.INSTITUTE_VIEW_FINANCIAL_REPORTS,
    PERMISSIONS.INSTITUTE_MANAGE_BILLING,
    PERMISSIONS.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS,
    PERMISSIONS.INSTITUTE_VIEW_STAFF_ATTENDANCE_EVIDENCE,
    PERMISSIONS.INSTITUTE_APPROVE_STAFF_CORRECTIONS,
    PERMISSIONS.ACADEMIC_VIEW_ASSIGNED_CLASSES,
    PERMISSIONS.ACADEMIC_MARK_STUDENT_ATTENDANCE,
    PERMISSIONS.ACADEMIC_MANAGE_ASSIGNMENTS,
    PERMISSIONS.ACADEMIC_MANAGE_MATERIALS,
    PERMISSIONS.ACADEMIC_CREATE_EXAMS,
    PERMISSIONS.ACADEMIC_EVALUATE_EXAMS,
    PERMISSIONS.ACADEMIC_SEND_CLASS_ANNOUNCEMENTS,
    PERMISSIONS.INSTITUTE_MANAGE_BRANCHES,
    PERMISSIONS.INSTITUTE_MANAGE_USERS,
    PERMISSIONS.INSTITUTE_ACCESS_ALL_BRANCHES,
    PERMISSIONS.INSTITUTE_VIEW_STUDENTS,
    PERMISSIONS.DOCUMENTS_ISSUE,
    PERMISSIONS.DOCUMENTS_APPROVE,
  ],
  [ROLES.PRINCIPAL]: PRINCIPAL_PERMISSIONS,
  [ROLES.BRANCH_ADMIN]: [...PRINCIPAL_PERMISSIONS, PERMISSIONS.INSTITUTE_MANAGE_FEES],
  [ROLES.ACCOUNTANT]: [
    PERMISSIONS.INSTITUTE_MANAGE_FEES,
    PERMISSIONS.INSTITUTE_VIEW_FINANCIAL_REPORTS,
    PERMISSIONS.INSTITUTE_VIEW_STUDENTS,
    PERMISSIONS.STAFF_ATTENDANCE_SELF_CHECKIN,
    PERMISSIONS.STAFF_ATTENDANCE_VIEW_OWN,
  ],
  [ROLES.ADMISSION_STAFF]: [
    PERMISSIONS.INSTITUTE_MANAGE_ADMISSIONS,
    PERMISSIONS.INSTITUTE_VIEW_STUDENTS,
    PERMISSIONS.STAFF_ATTENDANCE_SELF_CHECKIN,
    PERMISSIONS.STAFF_ATTENDANCE_VIEW_OWN,
  ],
  [ROLES.TEACHER]: [
    PERMISSIONS.ACADEMIC_VIEW_ASSIGNED_CLASSES,
    PERMISSIONS.ACADEMIC_MARK_STUDENT_ATTENDANCE,
    PERMISSIONS.ACADEMIC_MANAGE_ASSIGNMENTS,
    PERMISSIONS.ACADEMIC_MANAGE_MATERIALS,
    PERMISSIONS.ACADEMIC_EVALUATE_EXAMS,
    PERMISSIONS.ACADEMIC_SEND_CLASS_ANNOUNCEMENTS,
    PERMISSIONS.STAFF_ATTENDANCE_SELF_CHECKIN,
    PERMISSIONS.STAFF_ATTENDANCE_VIEW_OWN,
  ],
  [ROLES.STUDENT]: [
    PERMISSIONS.STUDENT_VIEW_OWN_PROFILE,
    PERMISSIONS.STUDENT_VIEW_OWN_ATTENDANCE,
    PERMISSIONS.STUDENT_VIEW_OWN_FEES,
    PERMISSIONS.STUDENT_SUBMIT_ASSIGNMENTS,
    PERMISSIONS.STUDENT_TAKE_EXAMS,
  ],
  [ROLES.PARENT]: [PERMISSIONS.STUDENT_VIEW_OWN_ATTENDANCE, PERMISSIONS.STUDENT_VIEW_OWN_FEES],
};

const SUBSCRIPTION_PLANS = [
  {
    code: 'STARTER',
    name: 'Starter',
    monthlyPricePaise: 49900,
    studentLimit: 100,
    teacherLimit: 15,
    storageLimitMb: 2048,
    notificationCredits: 1000,
    customDomainAllowed: false,
    // Modules a new institute on this plan starts with (the operator can still change them).
    features: {
      websiteTemplates: ['classic-school', 'modern-coaching'],
      modules: [
        'academics',
        'teachers',
        'students',
        'admissions',
        'student_attendance',
        'fees',
        'timetable',
        'notifications',
      ],
    },
  },
  {
    code: 'GROWTH',
    name: 'Growth',
    monthlyPricePaise: 99900,
    studentLimit: 500,
    teacherLimit: 50,
    storageLimitMb: 10240,
    notificationCredits: 5000,
    customDomainAllowed: true,
    // Modules a new institute on this plan starts with (the operator can still change them).
    features: {
      websiteTemplates: ['classic-school', 'modern-coaching', 'minimal-academy'],
      modules: [
        'academics',
        'teachers',
        'students',
        'admissions',
        'student_attendance',
        'fees',
        'timetable',
        'notifications',
        'staff_attendance',
        'examinations',
        'assignments',
        'materials',
        'documents',
        'website',
      ],
    },
  },
  {
    code: 'PROFESSIONAL',
    name: 'Professional',
    monthlyPricePaise: 249900,
    studentLimit: 2000,
    teacherLimit: 200,
    storageLimitMb: 51200,
    notificationCredits: 25000,
    customDomainAllowed: true,
    // Modules a new institute on this plan starts with (the operator can still change them).
    features: {
      websiteTemplates: ['classic-school', 'modern-coaching', 'minimal-academy'],
      modules: [
        'academics',
        'teachers',
        'students',
        'admissions',
        'student_attendance',
        'fees',
        'timetable',
        'notifications',
        'staff_attendance',
        'examinations',
        'assignments',
        'materials',
        'documents',
        'website',
        'parent_portal',
        'whatsapp',
        'sms',
        'ai_questions',
        'reports',
      ],
    },
  },
];

export const runSeed = async ({ connectionString = env.MIGRATION_DATABASE_URL || env.DATABASE_URL } = {}) => {
  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    await client.query('BEGIN');

    for (const role of ROLE_DEFINITIONS) {
      await client.query(
        `INSERT INTO edu.roles (code, name, scope, description)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
        [role.code, role.name, role.scope, role.description],
      );
    }

    for (const perm of PERMISSION_DEFINITIONS) {
      await client.query(
        `INSERT INTO edu.permissions (code, module, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module`,
        [perm.code, perm.module, perm.description],
      );
    }

    for (const [roleCode, permCodes] of Object.entries(ROLE_PERMISSION_MAP)) {
      for (const permCode of permCodes) {
        await client.query(
          `INSERT INTO edu.role_permissions (role_id, permission_id)
           SELECT r.id, p.id
           FROM edu.roles r, edu.permissions p
           WHERE r.code = $1 AND p.code = $2
           ON CONFLICT DO NOTHING`,
          [roleCode, permCode],
        );
      }
    }

    for (const plan of SUBSCRIPTION_PLANS) {
      await client.query(
        `INSERT INTO edu.subscription_plans (
           code, name, monthly_price_paise, student_limit, teacher_limit,
           storage_limit_mb, notification_credits, custom_domain_allowed, features
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name,
           monthly_price_paise = EXCLUDED.monthly_price_paise,
           student_limit = EXCLUDED.student_limit,
           teacher_limit = EXCLUDED.teacher_limit,
           storage_limit_mb = EXCLUDED.storage_limit_mb,
           notification_credits = EXCLUDED.notification_credits,
           custom_domain_allowed = EXCLUDED.custom_domain_allowed,
           features = EXCLUDED.features`,
        [
          plan.code,
          plan.name,
          plan.monthlyPricePaise,
          plan.studentLimit,
          plan.teacherLimit,
          plan.storageLimitMb,
          plan.notificationCredits,
          plan.customDomainAllowed,
          JSON.stringify(plan.features),
        ],
      );
    }

    // Fictional seed operator account (no real name/company).
    const operatorPasswordHash = await bcrypt.hash('Operator#2026!', env.BCRYPT_ROUNDS);
    await client.query(
      `INSERT INTO edu.operator_users (email, password_hash, full_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING`,
      ['operator@northstar-edu.example', operatorPasswordHash, 'Platform Operator'],
    );

    await client.query('COMMIT');
    logger.info('Database seed completed');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
};

// pathToFileURL encodes spaces (e.g. "C:\education saas"), which a hand-built file:// URL does not.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runSeed();
}
