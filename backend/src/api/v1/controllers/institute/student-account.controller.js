import { grantStudentSignIn, studentInvitationLink } from '../../../../modules/student/student-account.service.js';
import { respond } from './context.js';

export const grantSignIn = respond((ctx, req) => grantStudentSignIn(ctx, req.params.studentId), {
  status: 201,
  message: 'Student sign-in created.',
});

export const invitationLink = respond((ctx, req) => studentInvitationLink(ctx, req.params.studentId), {
  message: 'Invitation link created. Earlier links no longer work.',
});
