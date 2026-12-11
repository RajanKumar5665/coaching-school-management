import * as academic from '../../../../modules/academic/academic.service.js';
import { respond } from './context.js';

export const list = respond((ctx, req) => academic.listEntities(ctx, req.params.entity, req.query), {
  message: 'Records retrieved.',
});
export const create = respond((ctx, req) => academic.createEntity(ctx, req.params.entity, req.body), {
  status: 201,
  message: 'Record created.',
});
export const update = respond((ctx, req) => academic.updateEntity(ctx, req.params.entity, req.params.id, req.body), {
  message: 'Record updated.',
});
export const archive = respond((ctx, req) => academic.archiveEntity(ctx, req.params.entity, req.params.id, req.body), {
  message: 'Record archived.',
});
