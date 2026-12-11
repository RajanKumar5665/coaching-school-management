import { getInstituteDashboard } from '../../../../modules/dashboard/dashboard.service.js';
import { getRegistrationQr } from '../../../../modules/institute/institute.service.js';
import { respond } from './context.js';

export const dashboard = respond((ctx) => getInstituteDashboard(ctx), { message: 'Dashboard retrieved.' });
export const context = respond((ctx, req) => req.instituteContext, { message: 'Institute context retrieved.' });
export const registrationQr = respond((ctx) => getRegistrationQr(ctx), { message: 'Registration QR retrieved.' });
