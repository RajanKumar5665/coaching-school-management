import * as enquiry from '../../../../modules/admission/enquiry.service.js';
import { respond } from './context.js';

const id = (req) => req.params.enquiryId;

export const list = respond((ctx, req) => enquiry.listEnquiries(ctx, req.query), { message: 'Enquiries retrieved.' });
export const get = respond((ctx, req) => enquiry.getEnquiry(ctx, id(req)), { message: 'Enquiry retrieved.' });
export const create = respond((ctx, req) => enquiry.createEnquiry(ctx, req.body), {
  status: 201,
  message: 'Enquiry recorded.',
});
export const update = respond((ctx, req) => enquiry.updateEnquiry(ctx, id(req), req.body), {
  message: 'Enquiry updated.',
});
export const addFollowUp = respond((ctx, req) => enquiry.addFollowUp(ctx, id(req), req.body), {
  status: 201,
  message: 'Follow-up logged.',
});
export const convert = respond((ctx, req) => enquiry.convertEnquiry(ctx, id(req), req.body), {
  status: 201,
  message: 'Enquiry converted into an admission request.',
});
export const archive = respond((ctx, req) => enquiry.archiveEnquiry(ctx, id(req), req.body), {
  message: 'Enquiry removed.',
});
export const counsellors = respond((ctx) => enquiry.listCounsellors(ctx), { message: 'Counsellors retrieved.' });
