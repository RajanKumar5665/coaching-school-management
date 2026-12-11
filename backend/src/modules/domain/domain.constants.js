export const DOMAIN_TYPES = Object.freeze({
  SUBDOMAIN: 'SUBDOMAIN',
  CUSTOM: 'CUSTOM',
});

export const DOMAIN_VERIFICATION_STATUS = Object.freeze({
  PENDING: 'PENDING',
  VERIFIED: 'VERIFIED',
  FAILED: 'FAILED',
});

export const SSL_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  FAILED: 'FAILED',
});

export const DOMAIN_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
});

export const DOMAIN_SORTABLE = Object.freeze({
  createdAt: 'd.created_at',
  domain: 'd.domain',
  status: 'd.status',
});
