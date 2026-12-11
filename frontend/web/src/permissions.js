// Mirrors backend PERMISSIONS codes. The server is the authority; the UI only hides what would be refused.
export const P = Object.freeze({
  MANAGE_PROFILE: 'institute:manage_profile',
  MANAGE_STUDENTS: 'institute:manage_students',
  MANAGE_ACADEMICS: 'institute:manage_academics',
  MANAGE_TEACHERS: 'institute:manage_teachers',
  MANAGE_ADMISSIONS: 'institute:manage_admissions',
  MANAGE_FEES: 'institute:manage_fees',
  MANAGE_BILLING: 'institute:manage_billing',
  VIEW_FINANCIAL_REPORTS: 'institute:view_financial_reports',
  VIEW_CLASSES: 'academic:view_assigned_classes',
  MARK_ATTENDANCE: 'academic:mark_student_attendance',
  MANAGE_ASSIGNMENTS: 'academic:manage_assignments',
  MANAGE_STAFF_ATTENDANCE: 'institute:manage_staff_attendance_settings',
  VIEW_STAFF_EVIDENCE: 'institute:view_staff_attendance_evidence',
  APPROVE_STAFF_CORRECTIONS: 'institute:approve_staff_corrections',
  STAFF_SELF_CHECKIN: 'staff_attendance:self_checkin',
  VIEW_STUDENTS: 'institute:view_students',
  MANAGE_BRANCHES: 'institute:manage_branches',
  MANAGE_USERS: 'institute:manage_users',
  ACCESS_ALL_BRANCHES: 'institute:access_all_branches',
  CREATE_EXAMS: 'academic:create_exams',
  EVALUATE_EXAMS: 'academic:evaluate_exams',
  DOCUMENTS_ISSUE: 'documents:issue',
  DOCUMENTS_APPROVE: 'documents:approve',
  MANAGE_NOTIFICATIONS: 'institute:manage_notifications',
  SEND_CLASS_ANNOUNCEMENTS: 'academic:send_class_announcements',
});

/** Permissions an owner may grant a teacher (backend TEACHER_GRANTABLE_PERMISSIONS). */
export const TEACHER_GRANTABLE = Object.freeze([
  ['institute:manage_students', 'Manage students'],
  ['institute:manage_academics', 'Manage classes & batches'],
  ['institute:manage_admissions', 'Manage admissions'],
  ['institute:manage_fees', 'Manage fees'],
  ['institute:manage_notifications', 'Manage notifications'],
  ['institute:manage_website', 'Manage website'],
  ['academic:view_assigned_classes', 'View assigned classes'],
  ['academic:mark_student_attendance', 'Mark student attendance'],
  ['academic:manage_assignments', 'Manage assignments'],
  ['academic:manage_materials', 'Manage study materials'],
  ['academic:create_exams', 'Create exams'],
  ['academic:evaluate_exams', 'Evaluate exams'],
  ['academic:send_class_announcements', 'Send class announcements'],
  ['documents:issue', 'Request certificates'],
]);

export const can = (context, ...permissions) => permissions.some((p) => context.permissions.includes(p));

export const isSchool = (context) => context.instituteType === 'SCHOOL';
