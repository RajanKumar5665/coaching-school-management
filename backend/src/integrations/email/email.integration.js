import { env } from '../../config/env.js';
import { logger } from '../../shared/logger/logger.js';

const testEmailOutbox = [];

export const getTestEmailOutbox = () => [...testEmailOutbox];
export const clearTestEmailOutbox = () => {
  testEmailOutbox.length = 0;
};

export const sendEmail = async ({ to, subject, template, payload = {} }) => {
  if (env.NODE_ENV === 'test') {
    testEmailOutbox.push({ to, subject, template, payload, sentAt: new Date().toISOString() });
    return { accepted: true, provider: 'test-outbox' };
  }

  // SMTP / SES / Resend driver plugs in here without logging sensitive credentials.
  logger.info('Email dispatch queued', { template, recipientDomain: String(to).split('@')[1] || 'unknown' });
  return { accepted: true, provider: 'configured-driver' };
};
