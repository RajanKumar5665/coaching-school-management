import * as admissions from '../../../../modules/admission/admission.service.js';
import * as enrollments from '../../../../modules/student/batch-enrollment.service.js';
import * as students from '../../../../modules/student/student.service.js';
import { respond } from './context.js';

export const create = respond((ctx, req) => students.createStudent(ctx, req.body), {
  status: 201,
  message: 'Student admitted.',
});
export const list = respond((ctx, req) => students.listStudents(ctx, req.query), { message: 'Students retrieved.' });
export const get = respond((ctx, req) => students.getStudent(ctx, req.params.studentId), {
  message: 'Student retrieved.',
});
export const update = respond((ctx, req) => students.updateStudent(ctx, req.params.studentId, req.body), {
  message: 'Student updated.',
});
export const changeStatus = respond((ctx, req) => students.changeStudentStatus(ctx, req.params.studentId, req.body), {
  message: 'Student status changed.',
});

export const createAdmission = respond((ctx, req) => admissions.createAdmission(ctx, req.body), {
  status: 201,
  message: 'Admission request created.',
});
export const listAdmissions = respond((ctx, req) => admissions.listAdmissions(ctx, req.query), {
  message: 'Admission requests retrieved.',
});
export const approveAdmission = respond(
  (ctx, req) => admissions.approveAdmission(ctx, req.params.admissionId, req.body),
  { message: 'Admission approved.' },
);
export const rejectAdmission = respond(
  (ctx, req) => admissions.rejectAdmission(ctx, req.params.admissionId, req.body),
  { message: 'Admission rejected.' },
);

export const listEnrollments = respond((ctx, req) => enrollments.listEnrollments(ctx, req.params.studentId), {
  message: 'Batch enrollments retrieved.',
});
export const enroll = respond((ctx, req) => enrollments.enrollInBatch(ctx, req.params.studentId, req.body), {
  status: 201,
  message: 'Student enrolled in the batch.',
});
export const endEnrollment = respond(
  (ctx, req) => enrollments.endEnrollment(ctx, req.params.studentId, req.params.enrollmentId, req.body),
  { message: 'Batch enrollment ended.' },
);
