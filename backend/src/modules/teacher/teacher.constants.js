import { PERMISSIONS } from '../../shared/constants/app.constants.js';

export const TEACHER_SORTABLE = Object.freeze({
  createdAt: 't.created_at',
  fullName: 'u.full_name',
  employeeCode: 't.employee_code',
  joiningDate: 't.joining_date',
});

export const TEACHER_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', ON_LEAVE: 'ON_LEAVE', INACTIVE: 'INACTIVE' });

/**
 * Extra permissions an owner may grant a teacher. Anything that manages teachers, billing, the
 * institute profile, or staff-attendance evidence is deliberately absent (owner-only).
 */
export const TEACHER_GRANTABLE_PERMISSIONS = Object.freeze([
  PERMISSIONS.INSTITUTE_MANAGE_STUDENTS,
  PERMISSIONS.INSTITUTE_MANAGE_ACADEMICS,
  PERMISSIONS.INSTITUTE_MANAGE_ADMISSIONS,
  PERMISSIONS.INSTITUTE_MANAGE_FEES,
  PERMISSIONS.INSTITUTE_MANAGE_NOTIFICATIONS,
  PERMISSIONS.INSTITUTE_MANAGE_WEBSITE,
  PERMISSIONS.ACADEMIC_VIEW_ASSIGNED_CLASSES,
  PERMISSIONS.ACADEMIC_MARK_STUDENT_ATTENDANCE,
  PERMISSIONS.ACADEMIC_MANAGE_ASSIGNMENTS,
  PERMISSIONS.ACADEMIC_MANAGE_MATERIALS,
  PERMISSIONS.ACADEMIC_CREATE_EXAMS,
  PERMISSIONS.ACADEMIC_EVALUATE_EXAMS,
  PERMISSIONS.ACADEMIC_SEND_CLASS_ANNOUNCEMENTS,
  PERMISSIONS.DOCUMENTS_ISSUE,
]);
