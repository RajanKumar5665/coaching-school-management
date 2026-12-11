import { buildGroupIdCards, buildStudentIdCard } from '../../../../modules/student/student-id-card.service.js';
import { sendPdf, tenantCtx } from './context.js';

export const single = async (req, res) => sendPdf(res, await buildStudentIdCard(tenantCtx(req), req.params.studentId));
export const group = async (req, res) => sendPdf(res, await buildGroupIdCards(tenantCtx(req), req.query));
