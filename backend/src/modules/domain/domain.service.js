import { env } from '../../config/env.js';
import { withOperatorTransaction } from '../../database/transaction.js';
import { checkDomainDnsRecords } from '../../integrations/dns/dns.integration.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { generateOpaqueToken } from '../../shared/utils/crypto.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { assertCustomDomainAllowedForInstitute } from '../subscription/subscription.service.js';
import { DOMAIN_STATUS, DOMAIN_TYPES, DOMAIN_VERIFICATION_STATUS, SSL_STATUS } from './domain.constants.js';
import { domainRepository } from './domain.repository.js';

const buildDnsInstructions = (domainRecord) => {
  if (domainRecord.type === DOMAIN_TYPES.SUBDOMAIN) {
    return null;
  }
  return {
    txtRecord: {
      host: `_edu-verify.${domainRecord.domain}`,
      type: 'TXT',
      value: domainRecord.verificationToken,
    },
    cnameRecord: {
      host: domainRecord.domain,
      type: 'CNAME',
      target: env.PLATFORM_BASE_DOMAIN,
    },
  };
};

// Called inside an existing operator transaction during institute provisioning.
export const createInitialDomainsForInstitute = async ({ instituteId, subdomainSlug, customDomain = null }) => {
  const platformDomain = `${subdomainSlug}.${env.PLATFORM_BASE_DOMAIN}`;
  const created = [];

  const subRecord = await domainRepository.createDomain({
    instituteId,
    domain: platformDomain,
    type: DOMAIN_TYPES.SUBDOMAIN,
    isPrimary: !customDomain,
    verificationStatus: DOMAIN_VERIFICATION_STATUS.VERIFIED,
    sslStatus: SSL_STATUS.ACTIVE,
    status: DOMAIN_STATUS.ACTIVE,
  });
  created.push(subRecord);

  if (customDomain) {
    await assertCustomDomainAllowedForInstitute(instituteId);
    const customRecord = await domainRepository.createDomain({
      instituteId,
      domain: customDomain,
      type: DOMAIN_TYPES.CUSTOM,
      isPrimary: true,
      verificationStatus: DOMAIN_VERIFICATION_STATUS.PENDING,
      verificationToken: `edu-verify=${generateOpaqueToken(16)}`,
      sslStatus: SSL_STATUS.PENDING,
      status: DOMAIN_STATUS.ACTIVE,
    });
    created.push(customRecord);
  }

  return created.map((d) => ({ ...d, dnsInstructions: buildDnsInstructions(d) }));
};

export const listDomains = async (queryParams, { actorId }) =>
  withOperatorTransaction(async () => domainRepository.paginateAll(queryParams), {
    actor: `operator:${actorId}`,
    reason: 'list platform domains',
  });

export const addCustomDomain = async (instituteId, { domain }, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      await assertCustomDomainAllowedForInstitute(instituteId);

      const record = await domainRepository.createDomain({
        instituteId,
        domain,
        type: DOMAIN_TYPES.CUSTOM,
        isPrimary: false,
        verificationStatus: DOMAIN_VERIFICATION_STATUS.PENDING,
        verificationToken: `edu-verify=${generateOpaqueToken(16)}`,
        sslStatus: SSL_STATUS.PENDING,
        status: DOMAIN_STATUS.ACTIVE,
      });

      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'DOMAIN_ADDED',
        resourceType: 'institute_domain',
        resourceId: record.id,
        ipAddress,
        userAgent,
        metadata: { domain, type: DOMAIN_TYPES.CUSTOM },
      });

      return { ...record, dnsInstructions: buildDnsInstructions(record) };
    },
    { actor: `operator:${actorId}`, reason: 'add custom domain to institute' },
  );

export const verifyDomain = async (domainId, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const existing = await domainRepository.findById(domainId);
      if (!existing) {
        throw new AppError('Domain record not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }
      if (existing.type === DOMAIN_TYPES.SUBDOMAIN) {
        return { domain: existing, dnsCheck: { verified: true } };
      }

      const dnsCheck = await checkDomainDnsRecords({
        domain: existing.domain,
        expectedToken: existing.verificationToken,
        expectedCnameTarget: env.PLATFORM_BASE_DOMAIN,
      });

      const nextVerificationStatus = dnsCheck.verified
        ? DOMAIN_VERIFICATION_STATUS.VERIFIED
        : DOMAIN_VERIFICATION_STATUS.FAILED;

      const updated = await domainRepository.updateDomain(domainId, {
        verificationStatus: nextVerificationStatus,
      });

      await recordAudit({
        instituteId: existing.instituteId,
        actor: `operator:${actorId}`,
        action: 'DOMAIN_VERIFICATION_CHECKED',
        resourceType: 'institute_domain',
        resourceId: domainId,
        ipAddress,
        userAgent,
        metadata: { verified: dnsCheck.verified, domain: existing.domain },
      });

      return {
        domain: { ...updated, dnsInstructions: buildDnsInstructions(updated) },
        dnsCheck,
      };
    },
    { actor: `operator:${actorId}`, reason: 'verify institute custom domain DNS' },
  );

export const updateDomainStatus = async (
  domainId,
  { status, sslStatus },
  { actorId, ipAddress = null, userAgent = null },
) =>
  withOperatorTransaction(
    async () => {
      const existing = await domainRepository.findById(domainId);
      if (!existing) {
        throw new AppError('Domain record not found.', {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
        });
      }

      const updated = await domainRepository.updateDomain(domainId, { status, sslStatus });

      await recordAudit({
        instituteId: existing.instituteId,
        actor: `operator:${actorId}`,
        action: 'DOMAIN_STATUS_UPDATED',
        resourceType: 'institute_domain',
        resourceId: domainId,
        ipAddress,
        userAgent,
        metadata: { status, sslStatus },
      });

      return { ...updated, dnsInstructions: buildDnsInstructions(updated) };
    },
    { actor: `operator:${actorId}`, reason: 'update domain status or SSL state' },
  );
