import { useEffect, useState } from 'react';

import { request } from './api.js';
import { siteUrl } from './site-address.js';

/**
 * The institute at a web address (/<web-address>/...): { status: 'none' | 'loading' | 'ready' | 'missing',
 * institute }. 'none' when the page is not on an institute's address. Only public facts (name, type, code).
 */
export function useInstituteSite(webAddress) {
  const [site, setSite] = useState(() => ({ status: webAddress ? 'loading' : 'none', institute: null }));
  useEffect(() => {
    if (!webAddress) return undefined;
    const controller = new AbortController();
    request(`/public/institutes/${webAddress}`, { signal: controller.signal })
      .then(({ data }) => {
        setSite({ status: 'ready', institute: data });
        document.title = `${data.name} – ${document.title.split(' – ').at(-1)}`;
      })
      .catch((failure) => failure.name !== 'AbortError' && setSite({ status: 'missing', institute: null }));
    return () => controller.abort();
  }, [webAddress]);
  return site;
}

/** Links of an institute's own pages (its path locally, its subdomain in production). */
export const sitePaths = (webAddress) => ({
  staff: webAddress ? siteUrl(webAddress) : '/',
  student: webAddress ? siteUrl(webAddress, '/student') : '/student',
});

export const initialsOf = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
