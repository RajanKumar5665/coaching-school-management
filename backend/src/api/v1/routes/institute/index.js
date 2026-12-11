import { Router } from 'express';

import * as academicValidation from '../../../../modules/academic/academic.validation.js';
import * as branchValidation from '../../../../modules/branch/branch.validation.js';
import * as calendarValidation from '../../../../modules/calendar/calendar.validation.js';
import * as attendanceValidation from '../../../../modules/attendance/attendance.validation.js';
import * as aiQuestionValidation from '../../../../modules/ai-question/ai-question.validation.js';
import * as documentValidation from '../../../../modules/document/document.validation.js';
import * as admissionValidation from '../../../../modules/admission/admission.validation.js';
import * as enquiryValidation from '../../../../modules/admission/enquiry.validation.js';
import {
  requireAnyPermission,
  requireInstituteAuth,
  requirePermission,
  requireStaffMember,
  resolveInstituteContext,
} from '../../../../modules/auth/auth.middleware.js';
import * as examValidation from '../../../../modules/examination/examination.validation.js';
import * as feeValidation from '../../../../modules/fee/fee.validation.js';
import { HOMEWORK_FILE_MAX_BYTES } from '../../../../modules/homework/homework.service.js';
import * as homeworkValidation from '../../../../modules/homework/homework.validation.js';
import * as noticeValidation from '../../../../modules/notice/notice.validation.js';
import { LOGO_MAX_BYTES, SIGNATURE_MAX_BYTES } from '../../../../modules/institution/institution.constants.js';
import * as institutionValidation from '../../../../modules/institution/institution.validation.js';
import { env } from '../../../../config/env.js';
import { STUDENT_DOCUMENT_MAX_BYTES } from '../../../../modules/student/student-document.service.js';
import { IMPORT_MAX_BYTES } from '../../../../modules/student/student-import.service.js';
import * as staffValidation from '../../../../modules/staff-attendance/staff-attendance.validation.js';
import { SELFIE_MAX_BYTES } from '../../../../modules/staff-attendance/staff-attendance.service.js';
import * as promotionValidation from '../../../../modules/student/student-promotion.validation.js';
import * as studentValidation from '../../../../modules/student/student.validation.js';
import * as timetableValidation from '../../../../modules/timetable/timetable.validation.js';
import { requireModule } from '../../../../modules/entitlement/entitlement.middleware.js';
import { requireEntitledForWrites } from '../../../../modules/subscription/subscription.middleware.js';
import * as teacherValidation from '../../../../modules/teacher/teacher.validation.js';
import * as staffUserValidation from '../../../../modules/user/staff-user.validation.js';
import { MODULES, PERMISSIONS as P } from '../../../../shared/constants/app.constants.js';
import { singleUpload } from '../../../../shared/middlewares/upload.middleware.js';
import { validate } from '../../../../shared/middlewares/validate.middleware.js';
import { FILE_TYPES } from '../../../../shared/utils/file-sniff.util.js';
import * as academic from '../../controllers/institute/academic.controller.js';
import * as aiQuestion from '../../controllers/institute/ai-question.controller.js';
import * as attendance from '../../controllers/institute/attendance.controller.js';
import * as branch from '../../controllers/institute/branch.controller.js';
import * as calendar from '../../controllers/institute/calendar.controller.js';
import * as document from '../../controllers/institute/document.controller.js';
import * as exam from '../../controllers/institute/examination.controller.js';
import * as fee from '../../controllers/institute/fee.controller.js';
import * as homework from '../../controllers/institute/homework.controller.js';
import * as institution from '../../controllers/institute/institution.controller.js';
import * as modulesController from '../../controllers/institute/modules.controller.js';
import * as notice from '../../controllers/institute/notice.controller.js';
import * as staffAttendance from '../../controllers/institute/staff-attendance.controller.js';
import * as staffUser from '../../controllers/institute/staff-user.controller.js';
import * as enquiry from '../../controllers/institute/enquiry.controller.js';
import * as dashboardController from '../../controllers/institute/dashboard.controller.js';
import * as profileController from '../../controllers/institute/profile.controller.js';
import * as studentDocument from '../../controllers/institute/student-document.controller.js';
import * as studentIdCard from '../../controllers/institute/student-id-card.controller.js';
import * as studentImport from '../../controllers/institute/student-import.controller.js';
import * as studentPromotion from '../../controllers/institute/student-promotion.controller.js';
import * as studentAccount from '../../controllers/institute/student-account.controller.js';
import * as onlineExam from '../../controllers/institute/online-exam.controller.js';
import * as student from '../../controllers/institute/student.controller.js';
import * as staffCatalog from '../../controllers/institute/staff-catalog.controller.js';
import * as teacher from '../../controllers/institute/teacher.controller.js';
import * as timetable from '../../controllers/institute/timetable.controller.js';

// Institute portal (aud: 'institute'). Every route needs the X-Institute-Id header; the membership,
// role and permissions are resolved server-side. Writes are blocked once the subscription lapses.
const router = Router();
router.use(requireInstituteAuth, resolveInstituteContext, requireStaffMember, requireEntitledForWrites);

// Which modules the institute may use (drives the dashboard navigation).
router.get('/modules', modulesController.listMine);
router.get('/profile', profileController.getProfile);
router.get('/context', dashboardController.context);
router.get('/dashboard', dashboardController.dashboard);
router.get('/registration-qr', requirePermission(P.INSTITUTE_MANAGE_PROFILE), dashboardController.registrationQr);

// Institution setup (Phase 4): profile, logo, signatures and stamps, document settings, setup checklist.
// Every member may read the profile and logo; changing them needs institute:manage_profile.
const manageProfile = requirePermission(P.INSTITUTE_MANAGE_PROFILE);
const iv = institutionValidation;
const imageUpload = (maxBytes) =>
  singleUpload({ maxBytes, allowed: [FILE_TYPES.PNG, FILE_TYPES.JPEG, FILE_TYPES.WEBP] });
router.get('/institution/profile', institution.getProfile);
router.put('/institution/profile', manageProfile, validate({ body: iv.saveProfileSchema }), institution.saveProfile);
router.get('/institution/logo', institution.logo);
router.post('/institution/logo', manageProfile, imageUpload(LOGO_MAX_BYTES), institution.uploadLogo);
router.get('/institution/signatures', manageProfile, institution.listSignatures);
router.post(
  '/institution/signatures',
  manageProfile,
  imageUpload(SIGNATURE_MAX_BYTES),
  validate({ body: iv.signatureUploadSchema }),
  institution.uploadSignature,
);
router.patch(
  '/institution/signatures/:signatureId',
  manageProfile,
  validate({ params: iv.signatureParamSchema, body: iv.updateSignatureSchema }),
  institution.updateSignature,
);
router.get(
  '/institution/signatures/:signatureId/file',
  manageProfile,
  validate({ params: iv.signatureParamSchema }),
  institution.signatureFile,
);
router.get('/institution/documents', manageProfile, institution.listDocumentSettings);
router.put(
  '/institution/documents/:documentType',
  manageProfile,
  validate({ params: iv.documentParamSchema, body: iv.saveDocumentSettingsSchema }),
  institution.saveDocumentSettings,
);
router.get('/setup-checklist', manageProfile, institution.setupChecklist);

// Module entitlements are enforced server-side for every route group (SRS FR18).
router.use('/academics', requireModule(MODULES.ACADEMICS));
router.use('/timetable', requireModule(MODULES.ACADEMICS), requireModule(MODULES.TIMETABLE));
router.use('/calendar', requireModule(MODULES.ACADEMICS), requireModule(MODULES.TIMETABLE));
router.use('/homework', requireModule(MODULES.ACADEMICS), requireModule(MODULES.ASSIGNMENTS));
router.use('/teachers', requireModule(MODULES.TEACHERS));
router.use('/students', requireModule(MODULES.STUDENTS));
router.use('/admissions', requireModule(MODULES.ADMISSIONS));
router.use('/enquiries', requireModule(MODULES.ADMISSIONS));
router.use('/attendance', requireModule(MODULES.STUDENT_ATTENDANCE));
router.use('/fees', requireModule(MODULES.FEES));
router.use('/staff-attendance', requireModule(MODULES.STAFF_ATTENDANCE));
router.use('/exams', requireModule(MODULES.ACADEMICS), requireModule(MODULES.EXAMINATIONS));
router.use('/documents', requireModule(MODULES.DOCUMENTS));
router.use('/notices', requireModule(MODULES.NOTIFICATIONS));

const canViewClasses = requireAnyPermission(
  P.INSTITUTE_MANAGE_ACADEMICS,
  P.ACADEMIC_VIEW_ASSIGNED_CLASSES,
  P.INSTITUTE_MANAGE_STUDENTS,
  P.INSTITUTE_VIEW_STUDENTS,
);
const canSeeStudents = requireAnyPermission(
  P.INSTITUTE_MANAGE_STUDENTS,
  P.INSTITUTE_VIEW_STUDENTS,
  P.ACADEMIC_VIEW_ASSIGNED_CLASSES,
);
const canMarkAttendance = requireAnyPermission(P.INSTITUTE_MANAGE_STUDENTS, P.ACADEMIC_MARK_STUDENT_ATTENDANCE);
const manageAcademics = requirePermission(P.INSTITUTE_MANAGE_ACADEMICS);
const manageTeachers = requirePermission(P.INSTITUTE_MANAGE_TEACHERS);
const manageStudents = requirePermission(P.INSTITUTE_MANAGE_STUDENTS);
const manageAdmissions = requirePermission(P.INSTITUTE_MANAGE_ADMISSIONS);
const manageFees = requirePermission(P.INSTITUTE_MANAGE_FEES);

// Branches: every member lists the branches they can access (the branch switcher); adding and editing
// need institute:manage_branches (adding also needs access to every branch, checked in the service).
const manageBranches = requirePermission(P.INSTITUTE_MANAGE_BRANCHES);
const bv = branchValidation;
router.get('/branches', branch.list);
router.post('/branches', manageBranches, validate({ body: bv.createBranchSchema }), branch.create);
router.patch(
  '/branches/:branchId',
  manageBranches,
  validate({ params: bv.branchParamSchema, body: bv.updateBranchSchema }),
  branch.update,
);

// Users & access (staff accounts and the branches they work in)
const manageUsers = requirePermission(P.INSTITUTE_MANAGE_USERS);
const uv = staffUserValidation;
router.get('/users', manageUsers, staffUser.list);
router.post('/users', manageUsers, validate({ body: uv.createStaffUserSchema }), staffUser.create);
router.put(
  '/users/:memberId/access',
  manageUsers,
  validate({ params: uv.memberParamSchema, body: uv.setStaffAccessSchema }),
  staffUser.setAccess,
);
router.post(
  '/users/:memberId/status',
  manageUsers,
  validate({ params: uv.memberParamSchema, body: uv.setStaffStatusSchema }),
  staffUser.setStatus,
);

// Timetable (school sections) and batch schedules (coaching batches). Clashes are refused with 409.
const tt = timetableValidation;
router.get('/timetable', canViewClasses, validate({ query: tt.groupQuerySchema }), timetable.group);
router.get('/timetable/mine', canViewClasses, timetable.mine);
router.post('/timetable', manageAcademics, validate({ body: tt.createPeriodSchema }), timetable.create);
router.patch(
  '/timetable/:periodId',
  manageAcademics,
  validate({ params: tt.periodParamSchema, body: tt.updatePeriodSchema }),
  timetable.update,
);
router.delete(
  '/timetable/:periodId',
  manageAcademics,
  validate({ params: tt.periodParamSchema, body: tt.versionBodySchema }),
  timetable.remove,
);

// Academic calendar: every member reads it; academic managers keep it.
const cv = calendarValidation;
router.get('/calendar', validate({ query: cv.listEventsQuerySchema }), calendar.list);
router.post('/calendar', manageAcademics, validate({ body: cv.createEventSchema }), calendar.create);
router.patch(
  '/calendar/:eventId',
  manageAcademics,
  validate({ params: cv.eventParamSchema, body: cv.updateEventSchema }),
  calendar.update,
);
router.delete(
  '/calendar/:eventId',
  manageAcademics,
  validate({ params: cv.eventParamSchema, body: cv.versionBodySchema }),
  calendar.archive,
);

// Homework and assignments: academic managers and the teachers of the subject set and review them; anyone who
// teaches or manages the class reads them. Bytes go to private storage; download links are short-lived and signed.
const hw = homeworkValidation;
const manageHomework = requireAnyPermission(P.INSTITUTE_MANAGE_ACADEMICS, P.ACADEMIC_MANAGE_ASSIGNMENTS);
// Reading needs an academic permission: finance and admission staff (view-only student access) do not see homework.
const canSeeHomework = requireAnyPermission(
  P.INSTITUTE_MANAGE_ACADEMICS,
  P.ACADEMIC_MANAGE_ASSIGNMENTS,
  P.ACADEMIC_VIEW_ASSIGNED_CLASSES,
  P.INSTITUTE_MANAGE_STUDENTS,
);
const homeworkUpload = singleUpload({
  maxBytes: HOMEWORK_FILE_MAX_BYTES,
  allowed: [FILE_TYPES.PDF, FILE_TYPES.JPEG, FILE_TYPES.PNG, FILE_TYPES.WEBP],
});
router.get('/homework', canSeeHomework, validate({ query: hw.listHomeworkQuerySchema }), homework.list);
router.post('/homework', manageHomework, validate({ body: hw.createHomeworkSchema }), homework.create);
router.get('/homework/:homeworkId', canSeeHomework, validate({ params: hw.homeworkParamSchema }), homework.get);
router.patch(
  '/homework/:homeworkId',
  manageHomework,
  validate({ params: hw.homeworkParamSchema, body: hw.updateHomeworkSchema }),
  homework.update,
);
router.delete(
  '/homework/:homeworkId',
  manageHomework,
  validate({ params: hw.homeworkParamSchema, body: hw.versionBodySchema }),
  homework.archive,
);
router.post(
  '/homework/:homeworkId/attachments',
  manageHomework,
  validate({ params: hw.homeworkParamSchema }),
  homeworkUpload,
  homework.addAttachment,
);
router.get(
  '/homework/:homeworkId/files/:fileId/download',
  canSeeHomework,
  validate({ params: hw.fileParamSchema }),
  homework.download,
);
router.delete(
  '/homework/:homeworkId/files/:fileId',
  manageHomework,
  validate({ params: hw.fileParamSchema, body: hw.versionBodySchema }),
  homework.removeFile,
);
router.get(
  '/homework/:homeworkId/submissions',
  canSeeHomework,
  validate({ params: hw.homeworkParamSchema }),
  homework.submissions,
);
router.get(
  '/homework/:homeworkId/submissions/:studentId',
  canSeeHomework,
  validate({ params: hw.submissionParamSchema }),
  homework.submission,
);
router.put(
  '/homework/:homeworkId/submissions/:studentId',
  manageHomework,
  validate({ params: hw.submissionParamSchema, body: hw.recordSubmissionSchema }),
  homework.recordSubmission,
);
router.post(
  '/homework/:homeworkId/submissions/:studentId/files',
  manageHomework,
  validate({ params: hw.submissionParamSchema }),
  homeworkUpload,
  homework.addSubmissionFile,
);
router.post(
  '/homework/:homeworkId/submissions/:studentId/review',
  manageHomework,
  validate({ params: hw.submissionParamSchema, body: hw.reviewSubmissionSchema }),
  homework.review,
);

// Academics: /academics/:entity (sessions | standards | sections | courses | batches | subjects)
const a = academicValidation;
router.get(
  '/academics/:entity',
  canViewClasses,
  validate({ params: a.entityParamSchema, query: a.listQuerySchema }),
  academic.list,
);
router.post(
  '/academics/:entity',
  manageAcademics,
  validate({ params: a.entityParamSchema }),
  (req, res, next) => validate({ body: a.academicSchemas[req.params.entity].create })(req, res, next),
  academic.create,
);
router.patch(
  '/academics/:entity/:id',
  manageAcademics,
  validate({ params: a.entityIdParamSchema }),
  (req, res, next) => validate({ body: a.academicSchemas[req.params.entity].update })(req, res, next),
  academic.update,
);
router.delete(
  '/academics/:entity/:id',
  manageAcademics,
  validate({ params: a.entityIdParamSchema, body: a.deleteBodySchema }),
  academic.archive,
);

// Teachers (self-service leave routes first so "me" is not read as an id)
const t = teacherValidation;
router.get('/teachers/me/leaves', validate({ query: t.listLeavesQuerySchema }), teacher.myLeaves);
router.post('/teachers/me/leaves', validate({ body: t.createLeaveSchema }), teacher.requestLeave);
router.get('/teachers/leaves', manageTeachers, validate({ query: t.listLeavesQuerySchema }), teacher.listLeaves);
router.post(
  '/teachers/leaves/:leaveId/decision',
  manageTeachers,
  validate({ params: t.leaveParamSchema, body: t.decideLeaveSchema }),
  teacher.decideLeave,
);
// Departments and designations (before /teachers/:teacherId)
for (const [path, list, create, update, archive, createSchema, updateSchema] of [
  [
    'departments',
    'listDepartments',
    'createDepartment',
    'updateDepartment',
    'archiveDepartment',
    t.departmentSchema,
    t.updateDepartmentSchema,
  ],
  [
    'designations',
    'listDesignations',
    'createDesignation',
    'updateDesignation',
    'archiveDesignation',
    t.designationSchema,
    t.updateDesignationSchema,
  ],
]) {
  router.get(`/teachers/${path}`, manageTeachers, staffCatalog[list]);
  router.post(`/teachers/${path}`, manageTeachers, validate({ body: createSchema }), staffCatalog[create]);
  router.patch(
    `/teachers/${path}/:id`,
    manageTeachers,
    validate({ params: t.catalogParamSchema, body: updateSchema }),
    staffCatalog[update],
  );
  router.delete(
    `/teachers/${path}/:id`,
    manageTeachers,
    validate({ params: t.catalogParamSchema, body: t.catalogArchiveSchema }),
    staffCatalog[archive],
  );
}
router.get('/teachers', manageTeachers, validate({ query: t.listTeachersQuerySchema }), teacher.list);
router.post('/teachers', manageTeachers, validate({ body: t.createTeacherSchema }), teacher.create);
router.get('/teachers/:teacherId', manageTeachers, validate({ params: t.teacherParamSchema }), teacher.get);
router.patch(
  '/teachers/:teacherId',
  manageTeachers,
  validate({ params: t.teacherParamSchema, body: t.updateTeacherSchema }),
  teacher.update,
);
router.put(
  '/teachers/:teacherId/permissions',
  manageTeachers,
  validate({ params: t.teacherParamSchema, body: t.permissionsSchema }),
  teacher.setPermissions,
);
router.post(
  '/teachers/:teacherId/allocations',
  manageTeachers,
  validate({ params: t.teacherParamSchema, body: t.allocationSchema }),
  teacher.addAllocation,
);
router.delete(
  '/teachers/:teacherId/allocations/:allocationId',
  manageTeachers,
  validate({ params: t.allocationParamSchema }),
  teacher.removeAllocation,
);
router.get(
  '/teachers/:teacherId/salaries',
  manageTeachers,
  validate({ params: t.teacherParamSchema }),
  teacher.listSalaries,
);
router.post(
  '/teachers/:teacherId/salaries',
  manageTeachers,
  validate({ params: t.teacherParamSchema, body: t.salarySchema }),
  teacher.recordSalary,
);

// Students
const s = studentValidation;
router.get('/students', canSeeStudents, validate({ query: s.listStudentsQuerySchema }), student.list);
router.post('/students', manageStudents, validate({ body: s.createStudentSchema }), student.create);

// Bulk import (.xlsx/.csv): queued job, all-or-nothing; registered before /students/:studentId
router.get(
  '/students/imports/template',
  manageStudents,
  validate({ query: s.importTemplateQuerySchema }),
  studentImport.template,
);
router.get('/students/imports', manageStudents, studentImport.list);
router.post(
  '/students/imports',
  manageStudents,
  singleUpload({ maxBytes: IMPORT_MAX_BYTES, allowed: [FILE_TYPES.XLSX, FILE_TYPES.CSV] }),
  studentImport.create,
);
router.get('/students/imports/:jobId', manageStudents, validate({ params: s.importParamSchema }), studentImport.get);

// ID cards (PDF): a whole section/batch, or one student
router.get('/students/id-cards', manageStudents, validate({ query: s.idCardGroupQuerySchema }), studentIdCard.group);
router.get(
  '/students/:studentId/id-card',
  manageStudents,
  validate({ params: s.studentParamSchema }),
  studentIdCard.single,
);
// Year-end promotion (schools) and roll numbers; registered before /students/:studentId
const pv = promotionValidation;
router.post(
  '/students/promotions',
  manageStudents,
  validate({ body: pv.promoteSectionSchema }),
  studentPromotion.promote,
);
router.get(
  '/students/promotions',
  manageStudents,
  validate({ query: pv.promotionHistoryQuerySchema }),
  studentPromotion.history,
);
router.post(
  '/students/roll-numbers',
  manageStudents,
  validate({ body: pv.rollNumbersSchema }),
  studentPromotion.rollNumbers,
);
router.get(
  '/students/:studentId/promotions',
  canSeeStudents,
  validate({ params: s.studentParamSchema }),
  studentPromotion.studentHistory,
);
router.get(
  '/students/:studentId/batches',
  canSeeStudents,
  validate({ params: s.studentParamSchema }),
  student.listEnrollments,
);
router.post(
  '/students/:studentId/batches',
  manageStudents,
  validate({ params: s.studentParamSchema, body: s.enrollBatchSchema }),
  student.enroll,
);
router.post(
  '/students/:studentId/batches/:enrollmentId/end',
  manageStudents,
  validate({ params: s.enrollmentParamSchema, body: s.endEnrollmentSchema }),
  student.endEnrollment,
);
router.get('/students/:studentId', canSeeStudents, validate({ params: s.studentParamSchema }), student.get);
router.patch(
  '/students/:studentId',
  manageStudents,
  validate({ params: s.studentParamSchema, body: s.updateStudentSchema }),
  student.update,
);
router.post(
  '/students/:studentId/status',
  manageStudents,
  validate({ params: s.studentParamSchema, body: s.changeStatusSchema }),
  student.changeStatus,
);
// The student's own sign-in (student portal: online tests). Activation link goes to the student's email.
router.post(
  '/students/:studentId/sign-in',
  manageStudents,
  validate({ params: s.studentParamSchema }),
  studentAccount.grantSignIn,
);
// A copyable activation link for that sign-in (shown once; replaces the previous link).
router.post(
  '/students/:studentId/sign-in/link',
  manageStudents,
  validate({ params: s.studentParamSchema }),
  studentAccount.invitationLink,
);

// Student photos and documents (bytes in private storage; links are short-lived and signed)
router.get(
  '/students/:studentId/documents',
  canSeeStudents,
  validate({ params: s.studentParamSchema }),
  studentDocument.list,
);
router.post(
  '/students/:studentId/documents',
  manageStudents,
  validate({ params: s.studentParamSchema }),
  singleUpload({
    maxBytes: STUDENT_DOCUMENT_MAX_BYTES,
    allowed: [FILE_TYPES.JPEG, FILE_TYPES.PNG, FILE_TYPES.WEBP, FILE_TYPES.PDF],
  }),
  validate({ body: s.uploadDocumentSchema }),
  studentDocument.upload,
);
router.get(
  '/students/:studentId/photo',
  canSeeStudents,
  validate({ params: s.studentParamSchema }),
  studentDocument.photo,
);
router.get(
  '/students/:studentId/documents/:documentId/download',
  canSeeStudents,
  validate({ params: s.documentParamSchema }),
  studentDocument.download,
);
router.delete(
  '/students/:studentId/documents/:documentId',
  manageStudents,
  validate({ params: s.documentParamSchema, body: s.archiveDocumentSchema }),
  studentDocument.archive,
);

// Admissions
const ad = admissionValidation;
router.get('/admissions', manageAdmissions, validate({ query: ad.listAdmissionsQuerySchema }), student.listAdmissions);
router.post('/admissions', manageAdmissions, validate({ body: ad.createAdmissionSchema }), student.createAdmission);
router.post(
  '/admissions/:admissionId/approve',
  manageAdmissions,
  validate({ params: ad.admissionParamSchema, body: ad.approveAdmissionSchema }),
  student.approveAdmission,
);
router.post(
  '/admissions/:admissionId/reject',
  manageAdmissions,
  validate({ params: ad.admissionParamSchema, body: ad.rejectAdmissionSchema }),
  student.rejectAdmission,
);

// Admission enquiries (leads before an admission request)
const eq = enquiryValidation;
const eqParams = { params: eq.enquiryParamSchema };
router.get('/enquiries', manageAdmissions, validate({ query: eq.listEnquiriesQuerySchema }), enquiry.list);
router.post('/enquiries', manageAdmissions, validate({ body: eq.createEnquirySchema }), enquiry.create);
router.get('/enquiries/counsellors', manageAdmissions, enquiry.counsellors);
router.get('/enquiries/:enquiryId', manageAdmissions, validate(eqParams), enquiry.get);
router.patch(
  '/enquiries/:enquiryId',
  manageAdmissions,
  validate({ ...eqParams, body: eq.updateEnquirySchema }),
  enquiry.update,
);
router.delete(
  '/enquiries/:enquiryId',
  manageAdmissions,
  validate({ ...eqParams, body: eq.archiveEnquirySchema }),
  enquiry.archive,
);
router.post(
  '/enquiries/:enquiryId/follow-ups',
  manageAdmissions,
  validate({ ...eqParams, body: eq.followUpSchema }),
  enquiry.addFollowUp,
);
router.post(
  '/enquiries/:enquiryId/convert',
  manageAdmissions,
  validate({ ...eqParams, body: eq.convertEnquirySchema }),
  enquiry.convert,
);

// Student attendance (separate from staff GPS attendance, which arrives in Phase 3A)
const at = attendanceValidation;
router.post('/attendance', canMarkAttendance, validate({ body: at.markAttendanceSchema }), attendance.mark);
router.get('/attendance/groups', canMarkAttendance, attendance.groups);
router.get('/attendance/settings', canMarkAttendance, attendance.settings);
router.put(
  '/attendance/settings',
  manageStudents,
  validate({ body: at.attendanceSettingsSchema }),
  attendance.updateSettings,
);
router.get('/attendance/subjects', canMarkAttendance, validate({ query: at.groupQuerySchema }), attendance.subjects);
router.get('/attendance/roster', canMarkAttendance, validate({ query: at.rosterQuerySchema }), attendance.roster);
router.get('/attendance/report', canMarkAttendance, validate({ query: at.reportQuerySchema }), attendance.report);
router.get(
  '/attendance/students/:studentId',
  canSeeStudents,
  validate({ params: at.studentParamSchema, query: at.historyQuerySchema }),
  attendance.history,
);
router.get(
  '/attendance/corrections',
  canMarkAttendance,
  validate({ query: at.listCorrectionsQuerySchema }),
  attendance.listCorrections,
);
router.post(
  '/attendance/corrections',
  canMarkAttendance,
  validate({ body: at.createCorrectionSchema }),
  attendance.requestCorrection,
);
router.post(
  '/attendance/corrections/:correctionId/decision',
  manageStudents,
  validate({ params: at.correctionParamSchema, body: at.decideCorrectionSchema }),
  attendance.decideCorrection,
);

// Fees
const f = feeValidation;
router.get(
  '/fees/summary',
  requirePermission(P.INSTITUTE_VIEW_FINANCIAL_REPORTS),
  validate({ query: f.summaryQuerySchema }),
  fee.summary,
);
router.use('/fees', manageFees);
router.get('/fees/structures', validate({ query: f.listStructuresQuerySchema }), fee.listStructures);
router.post('/fees/structures', validate({ body: f.createStructureSchema }), fee.createStructure);
router.get('/fees/structures/:structureId', validate({ params: f.idParam('structureId') }), fee.getStructure);
router.patch(
  '/fees/structures/:structureId',
  validate({ params: f.idParam('structureId'), body: f.updateStructureSchema }),
  fee.updateStructure,
);
router.post(
  '/fees/structures/:structureId/invoices',
  validate({ params: f.idParam('structureId'), body: f.generateInvoicesSchema }),
  fee.generateInvoices,
);
router.get('/fees/discounts', validate({ query: f.discountQuerySchema }), fee.listDiscounts);
router.post('/fees/discounts', validate({ body: f.createDiscountSchema }), fee.createDiscount);
router.get('/fees/invoices', validate({ query: f.listInvoicesQuerySchema }), fee.listInvoices);
router.post('/fees/invoices', validate({ body: f.createInvoiceSchema }), fee.createInvoice);
router.post('/fees/invoices/late-fees', fee.applyLateFees);
router.get('/fees/invoices/:invoiceId', validate({ params: f.idParam('invoiceId') }), fee.getInvoice);
router.post(
  '/fees/invoices/:invoiceId/cancel',
  validate({ params: f.idParam('invoiceId'), body: f.cancelInvoiceSchema }),
  fee.cancelInvoice,
);
router.post(
  '/fees/invoices/:invoiceId/payments',
  validate({ params: f.idParam('invoiceId'), body: f.recordPaymentSchema }),
  fee.recordPayment,
);
router.get(
  '/fees/invoices/:invoiceId/online-orders',
  validate({ params: f.idParam('invoiceId') }),
  fee.listOnlineOrders,
);
router.post(
  '/fees/invoices/:invoiceId/online-orders',
  validate({ params: f.idParam('invoiceId'), body: f.createOnlineOrderSchema }),
  fee.createOnlineOrder,
);
router.post(
  '/fees/online-orders/:orderId/verify',
  validate({ params: f.idParam('orderId'), body: f.verifyOnlineOrderSchema }),
  fee.verifyOnlineOrder,
);
router.get('/fees/payments', validate({ query: f.listPaymentsQuerySchema }), fee.listPayments);
router.post(
  '/fees/payments/:paymentId/refunds',
  validate({ params: f.idParam('paymentId'), body: f.refundSchema }),
  fee.refundPayment,
);
router.get('/fees/receipts/:receiptId', validate({ params: f.idParam('receiptId') }), fee.getReceipt);
// Phase 6: categories, recurring fees, student ledger and dues
router.get('/fees/categories', fee.listCategories);
router.post('/fees/categories', validate({ body: f.createCategorySchema }), fee.createCategory);
router.patch(
  '/fees/categories/:categoryId',
  validate({ params: f.idParam('categoryId'), body: f.updateCategorySchema }),
  fee.updateCategory,
);
router.get('/fees/recurring', validate({ query: f.listRecurringQuerySchema }), fee.listRecurringFees);
router.post('/fees/recurring', validate({ body: f.createRecurringSchema }), fee.createRecurringFee);
router.post('/fees/recurring/generate', validate({ body: f.generateRecurringSchema }), fee.generateRecurringDues);
router.get('/fees/recurring/:recurringFeeId', validate({ params: f.idParam('recurringFeeId') }), fee.getRecurringFee);
router.patch(
  '/fees/recurring/:recurringFeeId',
  validate({ params: f.idParam('recurringFeeId'), body: f.updateRecurringSchema }),
  fee.updateRecurringFee,
);
router.get('/fees/dues', validate({ query: f.listDuesQuerySchema }), fee.listDues);
router.get('/fees/students/:studentId/ledger', validate({ params: f.idParam('studentId') }), fee.studentLedger);

// Staff GPS + live selfie attendance (Phase 3A). Evidence and corrections are owner/admin only.
const sa = staffValidation;
const selfCheckIn = requirePermission(P.STAFF_ATTENDANCE_SELF_CHECKIN);
const viewOwn = requireAnyPermission(P.STAFF_ATTENDANCE_VIEW_OWN, P.STAFF_ATTENDANCE_SELF_CHECKIN);
const staffAdmin = requireAnyPermission(
  P.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS,
  P.INSTITUTE_APPROVE_STAFF_CORRECTIONS,
  P.INSTITUTE_VIEW_STAFF_ATTENDANCE_EVIDENCE,
);
const selfie = singleUpload({
  field: 'photo',
  maxBytes: SELFIE_MAX_BYTES,
  allowed: [FILE_TYPES.JPEG, FILE_TYPES.PNG, FILE_TYPES.WEBP],
});
router.get(
  '/staff-attendance/settings',
  requireAnyPermission(P.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS, P.STAFF_ATTENDANCE_SELF_CHECKIN),
  staffAttendance.getSettings,
);
router.put(
  '/staff-attendance/settings',
  requirePermission(P.INSTITUTE_MANAGE_STAFF_ATTENDANCE_SETTINGS),
  validate({ body: sa.updateSettingsSchema }),
  staffAttendance.updateSettings,
);
router.post(
  '/staff-attendance/challenge',
  selfCheckIn,
  validate({ body: sa.challengeSchema }),
  staffAttendance.challenge,
);
router.post(
  '/staff-attendance/check-in',
  selfCheckIn,
  selfie,
  validate({ body: sa.punchSchema }),
  staffAttendance.checkIn,
);
router.post(
  '/staff-attendance/check-out',
  selfCheckIn,
  selfie,
  validate({ body: sa.punchSchema }),
  staffAttendance.checkOut,
);
router.get('/staff-attendance/me/today', viewOwn, staffAttendance.today);
router.get('/staff-attendance/me', viewOwn, validate({ query: sa.myHistoryQuerySchema }), staffAttendance.myHistory);
router.get(
  '/staff-attendance/records',
  staffAdmin,
  validate({ query: sa.recordsQuerySchema }),
  staffAttendance.records,
);
router.get(
  '/staff-attendance/records/:recordId',
  staffAdmin,
  validate({ params: sa.recordParamSchema }),
  staffAttendance.record,
);
router.get(
  '/staff-attendance/records/:recordId/evidence',
  requirePermission(P.INSTITUTE_VIEW_STAFF_ATTENDANCE_EVIDENCE),
  validate({ params: sa.recordParamSchema }),
  staffAttendance.evidence,
);
router.get(
  '/staff-attendance/summary',
  staffAdmin,
  validate({ query: sa.summaryQuerySchema }),
  staffAttendance.summary,
);
router.post(
  '/staff-attendance/corrections',
  selfCheckIn,
  validate({ body: sa.createCorrectionSchema }),
  staffAttendance.requestCorrection,
);
router.get(
  '/staff-attendance/corrections',
  requireAnyPermission(P.INSTITUTE_APPROVE_STAFF_CORRECTIONS, P.STAFF_ATTENDANCE_SELF_CHECKIN),
  validate({ query: sa.listCorrectionsQuerySchema }),
  staffAttendance.listCorrections,
);
router.post(
  '/staff-attendance/corrections/:correctionId/decision',
  requirePermission(P.INSTITUTE_APPROVE_STAFF_CORRECTIONS),
  validate({ params: sa.correctionParamSchema, body: sa.decideCorrectionSchema }),
  staffAttendance.decideCorrection,
);

// Examinations (Phase 7A): academic:create_exams sets up, reviews and publishes exams and enters any marks;
// academic:evaluate_exams enters marks only for the subjects and classes the teacher teaches (checked in the
// service). Marks change only while the exam is open for marks entry (enforced by the database too).
const ev = examValidation;
const manageExams = requirePermission(P.ACADEMIC_CREATE_EXAMS);
const canSeeExams = requireAnyPermission(P.ACADEMIC_CREATE_EXAMS, P.ACADEMIC_EVALUATE_EXAMS);
router.get('/exams/grading-scales', canSeeExams, exam.listScales);
router.post('/exams/grading-scales', manageExams, validate({ body: ev.createScaleSchema }), exam.createScale);
router.patch(
  '/exams/grading-scales/:scaleId',
  manageExams,
  validate({ params: ev.scaleParamSchema, body: ev.updateScaleSchema }),
  exam.updateScale,
);
// Question bank and online tests (Phase 7B): exam managers only. A paper's questions are copies of bank
// questions, frozen once a student starts (enforced by the database).
router.get('/exams/questions', manageExams, validate({ query: ev.listQuestionsQuerySchema }), onlineExam.listQuestions);
router.post('/exams/questions', manageExams, validate({ body: ev.createQuestionSchema }), onlineExam.createQuestion);
router.get(
  '/exams/questions/:questionId',
  manageExams,
  validate({ params: ev.questionParamSchema }),
  onlineExam.getQuestion,
);
router.patch(
  '/exams/questions/:questionId',
  manageExams,
  validate({ params: ev.questionParamSchema, body: ev.updateQuestionSchema }),
  onlineExam.updateQuestion,
);
// AI question generator (Phase 9): exam managers draft questions from a PDF and save chosen ones to the bank.
const aiv = aiQuestionValidation;
const aiQuestions = [requireModule(MODULES.AI_QUESTIONS), manageExams];
router.get('/exams/ai-questions', aiQuestions, validate({ query: aiv.listGenerationsQuerySchema }), aiQuestion.list);
router.post(
  '/exams/ai-questions',
  aiQuestions,
  singleUpload({ maxBytes: env.AI_PDF_MAX_MB * 1024 * 1024, allowed: [FILE_TYPES.PDF] }),
  validate({ body: aiv.generateBankSchema }),
  aiQuestion.generate,
);
router.get(
  '/exams/ai-questions/:generationId',
  aiQuestions,
  validate({ params: aiv.generationParamSchema }),
  aiQuestion.get,
);
router.post(
  '/exams/ai-questions/:generationId/save',
  aiQuestions,
  validate({ params: aiv.generationParamSchema, body: aiv.saveToBankSchema }),
  aiQuestion.save,
);
router.get('/exams', canSeeExams, validate({ query: ev.listExamsQuerySchema }), exam.list);
router.post('/exams', manageExams, validate({ body: ev.createExamSchema }), exam.create);
router.get('/exams/:examId', canSeeExams, validate({ params: ev.examParamSchema }), exam.get);
router.patch(
  '/exams/:examId',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.updateExamSchema }),
  exam.update,
);
router.delete(
  '/exams/:examId',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.versionBodySchema }),
  exam.remove,
);
router.post(
  '/exams/:examId/papers',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.createPaperSchema }),
  exam.addPaper,
);
router.patch(
  '/exams/:examId/papers/:paperId',
  manageExams,
  validate({ params: ev.paperParamSchema, body: ev.updatePaperSchema }),
  exam.updatePaper,
);
router.delete(
  '/exams/:examId/papers/:paperId',
  manageExams,
  validate({ params: ev.paperParamSchema, body: ev.versionBodySchema }),
  exam.removePaper,
);
router.post(
  '/exams/:examId/status',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.statusSchema }),
  exam.changeStatus,
);
router.post(
  '/exams/:examId/publish',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.versionBodySchema }),
  exam.publish,
);
router.post(
  '/exams/:examId/withdraw',
  manageExams,
  validate({ params: ev.examParamSchema, body: ev.withdrawSchema }),
  exam.withdraw,
);
router.get(
  '/exams/:examId/papers/:paperId/questions',
  manageExams,
  validate({ params: ev.paperParamSchema }),
  onlineExam.listPaperQuestions,
);
router.post(
  '/exams/:examId/papers/:paperId/questions',
  manageExams,
  validate({ params: ev.paperParamSchema, body: ev.addPaperQuestionsSchema }),
  onlineExam.addPaperQuestions,
);
router.delete(
  '/exams/:examId/papers/:paperId/questions/:paperQuestionId',
  manageExams,
  validate({ params: ev.paperQuestionParamSchema }),
  onlineExam.removePaperQuestion,
);
router.get(
  '/exams/:examId/papers/:paperId/attempts',
  manageExams,
  validate({ params: ev.paperParamSchema }),
  onlineExam.listAttempts,
);
router.get('/exams/:examId/sheets', canSeeExams, validate({ params: ev.examParamSchema }), exam.sheets);
router.get(
  '/exams/:examId/papers/:paperId/marks',
  canSeeExams,
  validate({ params: ev.paperParamSchema, query: ev.sheetQuerySchema }),
  exam.marksSheet,
);
router.put(
  '/exams/:examId/papers/:paperId/marks',
  canSeeExams,
  validate({ params: ev.paperParamSchema, body: ev.saveMarksSchema }),
  exam.saveMarks,
);
router.get('/exams/:examId/results', manageExams, validate({ params: ev.examParamSchema }), exam.results);
router.get(
  '/exams/:examId/results/:studentId',
  manageExams,
  validate({ params: ev.studentResultParamSchema }),
  exam.studentResult,
);

// Documents (Phase 8): certificates with approval, marksheet PDFs, numbering and history. documents:issue
// drafts certificates and sends them for approval; documents:approve also issues, rejects and cancels
// (checked again in the service). Which students' documents a member sees follows their branches (RLS).
const dv = documentValidation;
const canUseDocuments = requireAnyPermission(P.DOCUMENTS_ISSUE, P.DOCUMENTS_APPROVE);
const approveDocuments = requirePermission(P.DOCUMENTS_APPROVE);
router.get('/documents/types', canUseDocuments, document.types);
router.get('/documents/counts', canUseDocuments, document.counts);
router.get(
  '/documents/marksheets/:examId',
  requireModule(MODULES.EXAMINATIONS),
  requireAnyPermission(P.DOCUMENTS_ISSUE, P.DOCUMENTS_APPROVE, P.ACADEMIC_CREATE_EXAMS),
  validate({ params: dv.marksheetParamSchema, query: dv.marksheetQuerySchema }),
  document.marksheets,
);
router.get('/documents', canUseDocuments, validate({ query: dv.listDocumentsQuerySchema }), document.list);
router.post('/documents', canUseDocuments, validate({ body: dv.createDocumentSchema }), document.create);
router.get('/documents/:documentId', canUseDocuments, validate({ params: dv.documentParamSchema }), document.get);
router.get('/documents/:documentId/pdf', canUseDocuments, validate({ params: dv.documentParamSchema }), document.pdf);
router.put(
  '/documents/:documentId',
  canUseDocuments,
  validate({ params: dv.documentParamSchema, body: dv.updateDocumentSchema }),
  document.update,
);
for (const [action, guard, schema] of [
  ['submit', canUseDocuments, dv.versionSchema],
  ['recall', canUseDocuments, dv.versionSchema],
  ['approve', approveDocuments, dv.approveSchema],
  ['reject', approveDocuments, dv.rejectSchema],
  ['cancel', approveDocuments, dv.cancelSchema],
]) {
  router.post(
    `/documents/:documentId/${action}`,
    guard,
    validate({ params: dv.documentParamSchema, body: schema }),
    document[action],
  );
}

// Notice board (Phase 9). Managers of notifications or academics post to every student, a branch or any
// class; teachers with academic:send_class_announcements post to a section or batch they teach.
const nv = noticeValidation;
const canPostNotices = requireAnyPermission(
  P.INSTITUTE_MANAGE_NOTIFICATIONS,
  P.INSTITUTE_MANAGE_ACADEMICS,
  P.ACADEMIC_SEND_CLASS_ANNOUNCEMENTS,
);
router.get('/notices', canPostNotices, validate({ query: nv.listNoticesQuerySchema }), notice.list);
router.post('/notices', canPostNotices, validate({ body: nv.createNoticeSchema }), notice.create);
router.patch(
  '/notices/:noticeId',
  canPostNotices,
  validate({ params: nv.noticeParamSchema, body: nv.updateNoticeSchema }),
  notice.update,
);
router.post(
  '/notices/:noticeId/archive',
  canPostNotices,
  validate({ params: nv.noticeParamSchema, body: nv.archiveNoticeSchema }),
  notice.archive,
);

export default router;
