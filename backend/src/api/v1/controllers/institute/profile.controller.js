import { getTenantProfile } from '../../../../modules/institute/institute.service.js';
import { respond } from './context.js';

export const getProfile = respond((ctx) => getTenantProfile(ctx), { message: 'Institute profile retrieved.' });
