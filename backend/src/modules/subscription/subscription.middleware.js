import { withInstituteTransaction } from '../../database/transaction.js';
import { assertSubscriptionEntitled } from './subscription.service.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Institute data stays readable after a subscription lapses, but writes are blocked until renewal.
 * Must run after resolveInstituteContext.
 */
export const requireEntitledForWrites = async (req, res, next) => {
  if (READ_METHODS.has(req.method)) {
    return next();
  }
  try {
    // Subscription state is central (main database) even for dedicated institutes.
    await withInstituteTransaction(
      { instituteId: req.instituteContext.instituteId, actor: `user:${req.auth.actorId}`, userId: req.auth.actorId },
      () => assertSubscriptionEntitled(req.instituteContext.instituteId),
    );
    return next();
  } catch (err) {
    return next(err);
  }
};
