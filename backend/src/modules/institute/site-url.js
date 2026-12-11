import { env } from '../../config/env.js';

/**
 * Link to a page of an institute's own site. page: '' (staff sign-in), '/student', '/activate', ...
 *   INSTITUTE_SITE_MODE=path       ${INSTITUTE_PORTAL_URL}/<web-address><page>      (local development)
 *   INSTITUTE_SITE_MODE=subdomain  <scheme>://<web-address>.<PLATFORM_BASE_DOMAIN><page>   (production)
 * The scheme (and a port, if any) in subdomain mode come from INSTITUTE_PORTAL_URL.
 */
export const instituteSiteUrl = (webAddress, page = '') => {
  if (env.INSTITUTE_SITE_MODE === 'subdomain') {
    const portal = new URL(env.INSTITUTE_PORTAL_URL);
    const port = portal.port ? `:${portal.port}` : '';
    return `${portal.protocol}//${webAddress}.${env.PLATFORM_BASE_DOMAIN}${port}${page || '/'}`;
  }
  return `${env.INSTITUTE_PORTAL_URL}/${webAddress}${page}`;
};
