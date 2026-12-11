import { Router } from 'express';

import authRoutes from './auth.route.js';
import { instituteBillingRouter, webhookRouter } from './billing.route.js';
import fileRoutes from './file.route.js';
import healthRoutes from './health.route.js';
import institutePortalRoutes from './institute/index.js';
import databaseConnectionRoutes from './platform/database-connection.route.js';
import domainRoutes from './platform/domain.route.js';
import instituteRoutes from './platform/institute.route.js';
import operatorAuthRoutes from './platform/operator-auth.route.js';
import operatorRoutes from './platform/operator.route.js';
import subscriptionRoutes from './platform/subscription.route.js';
import publicInstituteRoutes from './public-institute.route.js';
import publicResultRoutes from './public-result.route.js';
import studentPortalRoutes from './student/index.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/files', fileRoutes);
router.use('/public', publicResultRoutes);
router.use('/public', publicInstituteRoutes);
router.use('/webhooks', webhookRouter);
router.use('/institute/billing', instituteBillingRouter);
router.use('/institute', institutePortalRoutes);
router.use('/student', studentPortalRoutes);

router.use('/operator/auth', operatorAuthRoutes);
router.use('/operator/database-connections', databaseConnectionRoutes);
router.use('/operator/institutes', instituteRoutes);
router.use('/operator/domains', domainRoutes);
router.use('/operator/subscriptions', subscriptionRoutes);
router.use('/operator', operatorRoutes);

export default router;
