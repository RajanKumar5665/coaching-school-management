import { queryOne } from '../../database/query.js';
import { withOperatorTransaction } from '../../database/transaction.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';

/**
 * Public: the institute at a web address (its slug), for its own sign-in pages (/<web-address> for staff,
 * /<web-address>/student for students). Only active institutes; only what a sign-in page shows.
 */
export const findInstituteByWebAddress = async (webAddress) => {
  const institute = await withOperatorTransaction(
    () =>
      queryOne(
        `SELECT code, name, type, slug::text AS "webAddress", logo_url AS "logoUrl"
           FROM edu.institutes
          WHERE slug = $1 AND status = 'ACTIVE' AND deleted_at IS NULL`,
        [webAddress],
      ),
    { actor: 'public:institute-page', reason: 'Resolve an institute web address' },
  );
  if (!institute) {
    throw new AppError('There is no institute at this address.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
  return institute;
};
