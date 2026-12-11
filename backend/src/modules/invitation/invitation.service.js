import crypto from 'node:crypto';

import { env } from '../../config/env.js';
import { withAuthTransaction, withInstituteTransaction, withOperatorTransaction } from '../../database/transaction.js';
import { sendEmail } from '../../integrations/email/email.integration.js';
import { ERROR_CODES, ROLES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { generateOpaqueToken, sha256Hex } from '../../shared/utils/crypto.util.js';
import { recordAudit } from '../audit/audit.service.js';
import { instituteSiteUrl } from '../institute/site-url.js';
import { enqueueOutboxEvent, registerOutboxHandler } from '../outbox/outbox.service.js';
import { setUserPassword } from '../user/user.service.js';
import { ACCESS_GRANTED_EVENT, INVITATION_EVENT, INVITATION_TTL_MS } from './invitation.constants.js';
import { invitationRepository } from './invitation.repository.js';

const invalidInvitation = () =>
  new AppError('This invitation link is invalid, expired or already used.', {
    statusCode: 400,
    code: ERROR_CODES.INVITATION_INVALID,
  });

/**
 * Creates (or reuses) an invitation and queues its delivery, inside the caller's transaction.
 * No token exists yet: it is minted when the outbox event is delivered, after this transaction commits.
 */
export const createInvitation = async ({ instituteId, userId, purpose, createdBy }) => {
  const invitation = await invitationRepository.createOrReuse({ instituteId, userId, purpose, createdBy });
  await enqueueOutboxEvent({
    instituteId,
    eventType: INVITATION_EVENT,
    aggregateId: invitation.id,
    idempotencyKey: `invitation:${invitation.id}:${crypto.randomUUID()}`,
    payload: { invitationId: invitation.id },
  });
  return invitation;
};

/**
 * The activation page on the institute's own web address: /<web-address>/activate for staff and
 * /<web-address>/student/activate for students. The token is in the fragment, so it never reaches
 * servers in Referer headers or access logs.
 */
const activationUrl = (issued, rawToken) =>
  `${instituteSiteUrl(issued.institute_slug, issued.role_code === ROLES.STUDENT ? '/student/activate' : '/activate')}#token=${rawToken}`;

/** Writes a fresh token hash (replacing any earlier link of the invitation). Returns null when it is closed. */
const mintToken = async (invitationId, actor) => {
  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const issued = await withOperatorTransaction(
    () => invitationRepository.issueToken(invitationId, { tokenHash: sha256Hex(rawToken), expiresAt }),
    { actor, reason: 'issue invitation token' },
  );
  return issued && { issued, rawToken, expiresAt };
};

/** Outbox handler: mint a token (store only its hash), then email the link outside any transaction. */
const deliverInvitation = async (event) => {
  const minted = await mintToken(event.payload.invitationId, 'system:outbox');
  if (!minted) return;
  const { issued, rawToken } = minted; // Already accepted or revoked: nothing to send.
  if (!issued.email) throw Object.assign(new Error('Invitation has no email channel'), { code: 'NO_EMAIL_ADDRESS' });

  // Link built from configured PUBLIC_BASE_URL (never the request host). The token is in the fragment,
  // so it is not sent to servers in Referer headers or access logs.
  await sendEmail({
    to: issued.email,
    subject: `Activate your ${env.APP_NAME} account for ${issued.institute_name}`,
    template: issued.purpose,
    payload: {
      fullName: issued.full_name,
      instituteName: issued.institute_name,
      activationUrl: activationUrl(issued, rawToken),
      expiresInHours: INVITATION_TTL_MS / 3_600_000,
    },
  });
};

registerOutboxHandler(INVITATION_EVENT, deliverInvitation);

/**
 * A copyable activation link for an open invitation, returned once to the caller who may grant this
 * access (the operator for an owner, staff who manage students for a student), to share on WhatsApp or
 * in person. Minting a link replaces any earlier link of the same invitation, so only the newest works.
 * Returns null when the invitation is no longer open (already accepted or revoked).
 */
export const issueInvitationLink = async (invitationId, { actor, instituteId, ipAddress = null, userAgent = null }) => {
  const minted = await mintToken(invitationId, actor);
  if (!minted) return null;
  await withOperatorTransaction(
    () =>
      recordAudit({
        instituteId,
        actor,
        action: 'INVITATION_LINK_ISSUED',
        resourceType: 'invitation',
        resourceId: invitationId,
        ipAddress,
        userAgent,
        metadata: { purpose: minted.issued.purpose },
      }),
    { actor, reason: 'audit invitation link' },
  );
  return {
    url: activationUrl(minted.issued, minted.rawToken),
    expiresAt: minted.expiresAt.toISOString(),
    email: minted.issued.email,
    fullName: minted.issued.full_name,
  };
};

/** The open invitation of one user in one institute, if any. */
export const findOpenInvitation = (instituteId, userId) =>
  withOperatorTransaction(() => invitationRepository.findOpenForUser(instituteId, userId), {
    actor: 'system:invitation-lookup',
    reason: 'find open invitation',
  });

/** The open owner invitation of an institute, if any. */
export const findOpenOwnerInvitation = (instituteId) =>
  withOperatorTransaction(() => invitationRepository.findOpenForInstituteOwner(instituteId), {
    actor: 'system:invitation-lookup',
    reason: 'find open owner invitation',
  });

/** Existing accounts (already have a password) are told about new access instead of being invited. */
export const notifyAccessGranted = ({ instituteId, userId }) =>
  enqueueOutboxEvent({
    instituteId,
    eventType: ACCESS_GRANTED_EVENT,
    aggregateId: userId,
    idempotencyKey: `access-granted:${instituteId}:${userId}`,
    payload: { userId },
  });

registerOutboxHandler(ACCESS_GRANTED_EVENT, async (event) => {
  const recipient = await withOperatorTransaction(
    () => invitationRepository.findNoticeRecipient(event.payload.userId, event.instituteId),
    { actor: 'system:outbox', reason: 'load access notice recipient' },
  );
  if (!recipient?.email) return;
  await sendEmail({
    to: recipient.email,
    subject: `You now have access to ${recipient.institute_name} on ${env.APP_NAME}`,
    template: 'ACCESS_GRANTED',
    payload: {
      fullName: recipient.full_name,
      instituteName: recipient.institute_name,
      loginUrl: recipient.institute_slug ? instituteSiteUrl(recipient.institute_slug) : `${env.INSTITUTE_PORTAL_URL}/`,
    },
  });
});

/** Public: set a password with a single-use invitation token. Claim and password change are atomic. */
export const acceptInvitation = async ({ token, password, ipAddress = null, userAgent = null }) => {
  const tokenHash = sha256Hex(token);
  const found = await withAuthTransaction({ actor: 'auth:invitation-lookup' }, () =>
    invitationRepository.findOpenByTokenHash(tokenHash),
  );
  if (!found) throw invalidInvitation();

  const accepted = await withInstituteTransaction(
    { instituteId: found.institute_id, actor: `user:${found.user_id}`, userId: found.user_id },
    async () => {
      const claimed = await invitationRepository.consume(tokenHash);
      if (!claimed) throw invalidInvitation();
      await setUserPassword(claimed.user_id, password);
      await recordAudit({
        instituteId: claimed.institute_id,
        actor: `user:${claimed.user_id}`,
        action: 'INVITATION_ACCEPTED',
        resourceType: 'invitation',
        resourceId: claimed.id,
        ipAddress,
        userAgent,
        metadata: { purpose: claimed.purpose },
      });
      return { activated: true };
    },
  );
  // Where to sign in next: the institute's web address, staff portal or student app.
  const landing = await withOperatorTransaction(
    () => invitationRepository.findLanding(found.institute_id, found.user_id),
    {
      actor: `user:${found.user_id}`,
      reason: 'activation landing page',
    },
  );
  return {
    ...accepted,
    webAddress: landing?.institute_slug ?? null,
    portal: landing?.role_code === ROLES.STUDENT ? 'student' : 'staff',
  };
};

/** Operator: queue a fresh owner invitation (the previous undelivered/unused token is replaced). */
export const resendOwnerInvitation = async (instituteId, { actorId, ipAddress = null, userAgent = null }) =>
  withOperatorTransaction(
    async () => {
      const open = await invitationRepository.findOpenForInstituteOwner(instituteId);
      if (!open) {
        throw new AppError('The owner has no pending invitation.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
      }
      await enqueueOutboxEvent({
        instituteId,
        eventType: INVITATION_EVENT,
        aggregateId: open.id,
        idempotencyKey: `invitation:${open.id}:${crypto.randomUUID()}`,
        payload: { invitationId: open.id },
      });
      await recordAudit({
        instituteId,
        actor: `operator:${actorId}`,
        action: 'OWNER_INVITATION_RESENT',
        resourceType: 'invitation',
        resourceId: open.id,
        ipAddress,
        userAgent,
      });
      return { queued: true };
    },
    { actor: `operator:${actorId}`, reason: 'resend owner invitation' },
  );

/** Operator: a copyable activation link for the institute owner (needs a recent password + code re-entry). */
export const ownerInvitationLink = async (instituteId, { actorId, ipAddress = null, userAgent = null }) => {
  const open = await findOpenOwnerInvitation(instituteId);
  const link =
    open && (await issueInvitationLink(open.id, { actor: `operator:${actorId}`, instituteId, ipAddress, userAgent }));
  if (!link) {
    throw new AppError('The owner has already activated their account; they sign in with their own password.', {
      statusCode: 409,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
    });
  }
  return link;
};
