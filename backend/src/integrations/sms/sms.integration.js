import { env } from '../../config/env.js';
import { logger } from '../../shared/logger/logger.js';

// Single place responsible for normalising 10-digit Indian mobile numbers to MSISDN (AI_RULES §2).
export const toMsisdn = (mobileIn) => {
  const digits = String(mobileIn).replace(/\D/g, '');
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits;
  }
  return digits;
};

const testOutbox = [];

export const getTestSmsOutbox = () => [...testOutbox];
export const clearTestSmsOutbox = () => {
  testOutbox.length = 0;
};

export const sendSms = async ({ to, templateId, message, approved = false }) => {
  if (!approved) {
    logger.warn('Blocked unapproved SMS template send', { templateId });
    return { queued: false, reason: 'UNAPPROVED_TEMPLATE' };
  }

  const msisdn = toMsisdn(to);

  if (env.NODE_ENV === 'test') {
    testOutbox.push({ msisdn, templateId, message, sentAt: new Date().toISOString() });
    return { accepted: true, provider: 'test-outbox' };
  }

  // Provider HTTP driver (MSG91 / SMSCountry) plugs in here in Phase 7.
  logger.info('SMS dispatch requested', { msisdnSuffix: msisdn.slice(-4), templateId });
  return { accepted: true, provider: 'configured-driver' };
};
