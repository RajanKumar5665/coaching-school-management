import * as ai from '../../../../modules/ai-question/ai-question.service.js';
import { respond } from './context.js';

const p = (req) => req.validated?.params ?? req.params;

export const list = respond((ctx, req) => ai.listBankGenerations(ctx, req.query), {
  message: 'AI question sets retrieved.',
});
export const generate = respond((ctx, req) => ai.generateForBank(ctx, req.upload, req.body), {
  status: 201,
  message: 'Questions drafted.',
});
export const get = respond((ctx, req) => ai.getBankGeneration(ctx, p(req).generationId), {
  message: 'AI question set retrieved.',
});
export const save = respond((ctx, req) => ai.saveToBank(ctx, p(req).generationId, req.body), {
  status: 201,
  message: 'Questions added to the bank.',
});
