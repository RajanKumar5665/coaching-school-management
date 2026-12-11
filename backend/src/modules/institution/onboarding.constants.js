/**
 * The setup checklist. Every item is evaluated from live data (never ticked by hand). `required` is the
 * default; the vendor can change it per institute (edu.onboarding_requirements). `page` is the portal
 * page that completes the item; `owner: 'VENDOR'` marks items only the vendor can complete.
 */
export const ONBOARDING_ITEMS = Object.freeze([
  {
    code: 'PROFILE',
    title: 'Institution profile',
    hint: 'Address, contact details and logo (schools: affiliation)',
    required: true,
    page: 'profile',
  },
  {
    code: 'BRANCHES',
    title: 'Branch details',
    hint: 'Every active branch has an address and a phone number',
    required: true,
    page: 'branches',
  },
  {
    code: 'SUPER_ADMIN',
    title: 'Super Admin account',
    hint: 'The owner has activated their account',
    required: true,
    page: null,
  },
  {
    code: 'ACADEMIC_SESSION',
    title: 'Academic session',
    hint: 'A current academic session is set',
    required: true,
    page: 'academics',
  },
  {
    code: 'MODULES',
    title: 'Modules enabled',
    hint: 'Students and academics are switched on',
    required: true,
    page: null,
    owner: 'VENDOR',
  },
  {
    code: 'MASTER_DATA',
    title: 'Classes or courses',
    hint: 'Schools: a class with a section. Coaching: a course with a batch',
    required: true,
    page: 'academics',
  },
  {
    code: 'SIGNATURES',
    title: 'Signatures and stamp',
    hint: 'At least one signature and one stamp uploaded',
    required: false,
    page: 'documents',
  },
  {
    code: 'DOCUMENT_SETTINGS',
    title: 'Document settings',
    hint: 'Numbering and templates saved for every document type',
    required: false,
    page: 'documents',
  },
  {
    code: 'INTEGRATIONS',
    title: 'Messaging integration',
    hint: 'WhatsApp, SMS or email is configured and active',
    required: false,
    page: null,
    owner: 'VENDOR',
  },
]);

export const ONBOARDING_CODES = Object.freeze(ONBOARDING_ITEMS.map((item) => item.code));
