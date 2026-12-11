/**
 * Providers the vendor can configure per institute and channel. `settings` are shown back to the console;
 * `secrets` are encrypted at rest and only their names are ever returned. Senders arrive in later phases
 * (payments: Phase 6, WhatsApp/SMS/email: Phase 10); until then a configuration is stored, not used.
 */
export const INTEGRATION_CHANNELS = Object.freeze(['WHATSAPP', 'SMS', 'EMAIL', 'PAYMENTS']);

export const INTEGRATION_PROVIDERS = Object.freeze({
  WHATSAPP: {
    META_CLOUD: {
      name: 'WhatsApp Cloud API (Meta)',
      settings: ['phoneNumberId', 'businessAccountId'],
      secrets: ['accessToken'],
    },
    GUPSHUP: { name: 'Gupshup', settings: ['appName', 'sourceNumber'], secrets: ['apiKey'] },
  },
  SMS: {
    MSG91: { name: 'MSG91', settings: ['senderId', 'dltEntityId'], secrets: ['authKey'] },
    TWILIO: { name: 'Twilio', settings: ['accountSid', 'fromNumber'], secrets: ['authToken'] },
  },
  EMAIL: {
    SMTP: { name: 'SMTP server', settings: ['host', 'port', 'username', 'fromEmail'], secrets: ['password'] },
    SENDGRID: { name: 'SendGrid', settings: ['fromEmail'], secrets: ['apiKey'] },
  },
  PAYMENTS: {
    RAZORPAY: { name: 'Razorpay', settings: ['keyId'], secrets: ['keySecret', 'webhookSecret'] },
  },
});

export const providerSpec = (channel, provider) => INTEGRATION_PROVIDERS[channel]?.[provider] ?? null;
