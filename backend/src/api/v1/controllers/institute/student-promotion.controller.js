import * as promotion from '../../../../modules/student/student-promotion.service.js';
import { respond } from './context.js';

export const promote = respond((ctx, req) => promotion.promoteSection(ctx, req.body), {
  message: 'Students moved to the new session.',
});
export const history = respond((ctx, req) => promotion.listPromotionHistory(ctx, req.query), {
  message: 'Promotion history retrieved.',
});
export const studentHistory = respond((ctx, req) => promotion.getStudentPromotions(ctx, req.params.studentId), {
  message: 'Promotion history retrieved.',
});
export const rollNumbers = respond((ctx, req) => promotion.assignRollNumbers(ctx, req.body), {
  message: 'Roll numbers assigned.',
});
