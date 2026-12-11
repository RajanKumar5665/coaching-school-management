import { withOperatorTransaction } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { operatorRepository } from './operator.repository.js';

export const getDashboardOverview = async ({ actorId }) =>
  withOperatorTransaction(async () => operatorRepository.getOverviewMetrics(), {
    actor: `operator:${actorId}`,
    reason: 'view operator platform overview',
  });

export const listSupportTickets = async (queryParams, { actorId }) =>
  withOperatorTransaction(async () => operatorRepository.paginateSupportTickets(queryParams), {
    actor: `operator:${actorId}`,
    reason: 'list platform support tickets',
  });

export const updateSupportTicket = async (ticketId, payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const { version, ...fields } = payload;
      const updated = await operatorRepository.updateSupportTicket(ticketId, fields, version);
      if (!updated) {
        throw new AppError('Support ticket not found or version mismatch.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }
      await recordAudit({
        instituteId: updated.instituteId,
        actor: `operator:${actorId}`,
        action: 'SUPPORT_TICKET_UPDATED',
        resourceType: 'support_ticket',
        resourceId: ticketId,
        ipAddress,
        userAgent,
        metadata: fields,
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'update support ticket' },
  );

export const listAnnouncements = async (pagination, { actorId }) =>
  withOperatorTransaction(async () => operatorRepository.listAnnouncements(pagination), {
    actor: `operator:${actorId}`,
    reason: 'list platform announcements',
  });

export const createAnnouncement = async (payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const announcement = await operatorRepository.createAnnouncement({
        ...payload,
        operatorId: actorId,
      });
      await recordAudit({
        actor: `operator:${actorId}`,
        action: 'PLATFORM_ANNOUNCEMENT_CREATED',
        resourceType: 'platform_announcement',
        resourceId: announcement.id,
        ipAddress,
        userAgent,
        metadata: { targetScope: announcement.targetScope, isPublished: announcement.isPublished },
      });
      return announcement;
    },
    { actor: `operator:${actorId}`, reason: 'create platform announcement' },
  );

export const updateAnnouncement = async (id, payload, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const { version, ...fields } = payload;
      const updated = await operatorRepository.updateAnnouncement(id, fields, version);
      if (!updated) {
        throw new AppError('Announcement not found or version mismatch.', {
          statusCode: 409,
          code: ERROR_CODES.STALE_RESOURCE,
        });
      }
      await recordAudit({
        actor: `operator:${actorId}`,
        action: 'PLATFORM_ANNOUNCEMENT_UPDATED',
        resourceType: 'platform_announcement',
        resourceId: id,
        ipAddress,
        userAgent,
        metadata: fields,
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'update platform announcement' },
  );

export const getPlatformSettings = async ({ actorId }) =>
  withOperatorTransaction(async () => operatorRepository.listPlatformSettings(), {
    actor: `operator:${actorId}`,
    reason: 'read global platform settings',
  });

export const updatePlatformSetting = async (key, { value }, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const updated = await operatorRepository.upsertPlatformSetting({
        key,
        value,
        operatorId: actorId,
      });
      await recordAudit({
        actor: `operator:${actorId}`,
        action: 'PLATFORM_SETTING_UPDATED',
        resourceType: 'platform_setting',
        resourceId: key,
        ipAddress,
        userAgent,
        metadata: { key },
      });
      return updated;
    },
    { actor: `operator:${actorId}`, reason: 'update global platform setting' },
  );

export const listAuditLogs = async (queryParams, { actorId }) =>
  withOperatorTransaction(async () => operatorRepository.paginateAuditLogs(queryParams), {
    actor: `operator:${actorId}`,
    reason: 'view platform audit logs',
  });
