import React from 'react';
import { createRoot } from 'react-dom/client';

import { subdomainOf } from './site-address.js';

// One web app, one portal per route. Each portal is loaded on its own (code and styles), so the operator
// console never ships to institute users and the styles of one portal cannot leak into another. Every
// portal guards its own pages: nothing but its sign-in renders until the server has accepted a session for
// that portal (operator, staff and student tokens are different and the API refuses the wrong one).
//
//   /operator      operator console (platform team)
//   /              institute staff portal (owners, admins, teachers)
//   /student       student app (/exam is the older link)
//   /results       public result check
//   /activate      set a password from an invitation link
//
// Every institute also has its own web address (chosen at onboarding), with the same portals branded
// with its name and opening straight into it:
//   /<web-address>                    staff sign-in of that institute
//   /<web-address>/student            its student app
//   /<web-address>/activate           staff invitation link
//   /<web-address>/student/activate   student invitation link
// In production (VITE_SITE_DOMAIN set) the same pages are on the institute's subdomain instead:
//   https://<web-address>.<site-domain>/, /student, /activate, /student/activate  (see site-address.js)
const WEB_ADDRESS = /^\/([a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9]))(\/student)?(\/activate)?$/;
const institutePage = (path) => {
  const m = WEB_ADDRESS.exec(path);
  if (!m) return null;
  const [, webAddress, student, activate] = m;
  const route = activate ? 'activate' : student ? 'student' : 'staff';
  return { portal: 'institute', route, webAddress, title: route === 'student' ? 'Student app' : 'Sign in' };
};
const ROUTES = [
  { match: (p) => p === '/operator' || p.startsWith('/operator/'), portal: 'operator', title: 'Operator console' },
  { match: (p) => p === '/student' || p === '/exam', portal: 'institute', route: 'student', title: 'Student app' },
  { match: (p) => p === '/results', portal: 'institute', route: 'results', title: 'Results' },
  { match: (p) => p === '/activate', portal: 'institute', route: 'activate', title: 'Activate your account' },
  { match: (p) => p === '/', portal: 'institute', route: 'staff', title: 'Institute' },
];

const root = createRoot(document.getElementById('root'));
const path = location.pathname.replace(/\/+$/, '') || '/';
const subdomain = subdomainOf();
let found = subdomain
  ? institutePage(path === '/' ? `/${subdomain}` : `/${subdomain}${path}`)
  : (ROUTES.find((r) => r.match(path)) ?? institutePage(path));
if (!found) {
  // Unknown address: go to the staff sign-in instead of a blank page.
  history.replaceState(null, '', '/');
  found = ROUTES.find((r) => r.route === 'staff');
}
document.title = `Northstar – ${found.title}`;

if (found.portal === 'operator') {
  import('./operator/console.jsx').then(({ OperatorApp: Portal }) => root.render(React.createElement(Portal)));
} else {
  import('./institute.jsx').then(({ InstituteApp: Portal }) =>
    root.render(React.createElement(Portal, { route: found.route, webAddress: found.webAddress ?? null })),
  );
}
