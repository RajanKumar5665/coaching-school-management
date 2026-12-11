/**
 * Where an institute's own pages live. Two modes, picked by VITE_SITE_DOMAIN at build time:
 *
 *   path (local development, VITE_SITE_DOMAIN empty)   http://localhost:5181/zm-public
 *                                                       http://localhost:5181/zm-public/student
 *   subdomain (production, VITE_SITE_DOMAIN=school.com) https://zm-public.school.com
 *                                                       https://zm-public.school.com/student
 *
 * In subdomain mode the operator console and the shared pages stay on the main host (school.com or
 * app.school.com). Kept free of imports: main.jsx reads it before any portal loads.
 */
export const SITE_DOMAIN = (import.meta.env.VITE_SITE_DOMAIN ?? '').trim().toLowerCase().replace(/^\.+/, '');

// Hosts under the site domain that are not institutes.
const PLATFORM_HOSTS = new Set(['www', 'app', 'api', 'operator', 'admin']);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;

/** The web address of the institute whose subdomain this page is on, or null. */
export function subdomainOf(hostname = location.hostname) {
  if (!SITE_DOMAIN) return null;
  const host = hostname.toLowerCase();
  if (!host.endsWith('.' + SITE_DOMAIN)) return null;
  const label = host.slice(0, -SITE_DOMAIN.length - 1);
  return LABEL.test(label) && !PLATFORM_HOSTS.has(label) ? label : null;
}

/** Full link to a page of an institute: page is '' (staff sign-in), '/student', '/activate', … */
export function siteUrl(webAddress, page = '') {
  if (!webAddress) return location.origin + (page || '/');
  if (SITE_DOMAIN) {
    const port = location.port ? ':' + location.port : '';
    return `${location.protocol}//${webAddress}.${SITE_DOMAIN}${port}${page || '/'}`;
  }
  return `${location.origin}/${webAddress}${page}`;
}

/** The address as people read it: "zm-public.school.com" or "localhost:5181/zm-public". */
export const siteHost = (webAddress) =>
  siteUrl(webAddress)
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '');

/** What goes before / after the web address in an input: ["localhost:5181/", ""] or ["", ".school.com"]. */
export const siteAffixes = () => (SITE_DOMAIN ? ['', '.' + SITE_DOMAIN] : [location.host + '/', '']);
