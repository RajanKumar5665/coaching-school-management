import { auditRepository } from './audit.repository.js';

export const recordAudit = async (payload) => auditRepository.insert(payload);
