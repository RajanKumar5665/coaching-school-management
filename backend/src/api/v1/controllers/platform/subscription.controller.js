import {
  changeSubscriptionPlan,
  createPlan,
  listInstitutePayments,
  listPlans,
  listSubscriptions,
  recordInstitutePlatformPayment,
  renewSubscription,
  runSubscriptionLifecycle,
  updatePlan,
} from '../../../../modules/subscription/subscription.service.js';
import { sendPaginated, sendSuccess } from '../../../../shared/http/response.js';

export const getPlans = async (req, res) => {
  const plans = await listPlans({ includeInactive: true }, { actorId: req.auth.actorId });
  return sendSuccess(res, { message: 'Subscription plans retrieved.', data: plans });
};

export const createPlanHandler = async (req, res) => {
  const data = await createPlan(req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Subscription plan created.', data });
};

export const updatePlanHandler = async (req, res) => {
  const data = await updatePlan(req.params.planId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Subscription plan updated.', data });
};

export const getSubscriptions = async (req, res) => {
  const result = await listSubscriptions(req.query, { actorId: req.auth.actorId });
  return sendPaginated(res, { message: 'Subscriptions retrieved.', ...result });
};

export const changePlan = async (req, res) => {
  const data = await changeSubscriptionPlan(req.params.subscriptionId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Subscription plan changed.', data });
};

export const renew = async (req, res) => {
  const data = await renewSubscription(req.params.subscriptionId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { message: 'Subscription renewed.', data });
};

export const getPayments = async (req, res) => {
  const result = await listInstitutePayments(req.params.instituteId, req.query, {
    actorId: req.auth.actorId,
  });
  return sendPaginated(res, { message: 'Platform payments retrieved.', ...result });
};

export const recordPayment = async (req, res) => {
  const data = await recordInstitutePlatformPayment(req.params.instituteId, req.body, {
    actorId: req.auth.actorId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Platform payment recorded.', data });
};

export const runLifecycle = async (req, res) => {
  const data = await runSubscriptionLifecycle({ actor: `operator:${req.auth.actorId}` });
  return sendSuccess(res, { message: 'Subscription lifecycle sweep completed.', data });
};
