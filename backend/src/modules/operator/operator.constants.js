export const TICKET_PRIORITIES = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
export const TICKET_STATUSES = Object.freeze(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']);
export const ANNOUNCEMENT_TARGET_SCOPES = Object.freeze(['ALL', 'SCHOOL', 'COACHING']);

export const TICKET_SORTABLE = Object.freeze({
  createdAt: 't.created_at',
  priority: 't.priority',
  status: 't.status',
});

export const AUDIT_SORTABLE = Object.freeze({
  createdAt: 'a.created_at',
  action: 'a.action',
});
