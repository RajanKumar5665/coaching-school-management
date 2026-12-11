import * as imports from '../../../../modules/student/student-import.service.js';
import { respond } from './context.js';

export const create = respond((ctx, req) => imports.createImportJob(ctx, req.upload), {
  status: 202,
  message: 'Import queued.',
});
export const list = respond((ctx) => imports.listImportJobs(ctx), { message: 'Imports retrieved.' });
export const get = respond((ctx, req) => imports.getImportJob(ctx, req.params.jobId), {
  message: 'Import retrieved.',
});

export const template = (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="student-import-${req.query.variant}.csv"`);
  res.status(200).send(imports.buildImportTemplateCsv(req.query.variant === 'school'));
};
