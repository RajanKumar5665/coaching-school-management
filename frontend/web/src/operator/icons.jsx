import React from 'react';

// In-house line icons for the operator console (24px grid, 1.8 stroke, currentColor) — no icon library.
// Keys match navigation pages and dashboard metrics.
const PATHS = {
  users: [
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    'M2 21a7 7 0 0 1 14 0',
    'M16 3.5a4 4 0 0 1 0 7',
    'M18 14a6 6 0 0 1 4 7',
  ],
  qr: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h3v3h-3z', 'M20 14v1', 'M14 20h1', 'M18 18h3v3'],
  overview: ['M3 3h7v9H3z', 'M14 3h7v5h-7z', 'M14 12h7v9h-7z', 'M3 16h7v5H3z'],
  institutes: ['M3 21h18', 'M4 21V10l8-6 8 6v11', 'M9 21v-5h6v5', 'M12 4V2', 'M12 2h3l-1 1.2 1 1.3h-3'],
  domains: [
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
    'M3 12h18',
    'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
  ],
  subscriptions: ['M4 6h16v13H4z', 'M4 10h16', 'M8 15h3', 'M16 3v4', 'M8 3v4'],
  plans: ['M4 5h16v4H4z', 'M4 13h7v6H4z', 'M15 13h5v6h-5z'],
  'support-tickets': [
    'M4 13v-1a8 8 0 0 1 16 0v1',
    'M4 13h3v6H5a1 1 0 0 1-1-1z',
    'M20 13h-3v6h2a1 1 0 0 0 1-1z',
    'M17 19c0 1.5-2 2-4 2',
  ],
  announcements: ['M3 10v4h3l7 4V6l-7 4z', 'M17 9a4 4 0 0 1 0 6', 'M6 14l1.5 5h2.5l-1-4.5'],
  'audit-logs': ['M6 3h9l4 4v14H6z', 'M14 3v5h5', 'M9 12h7', 'M9 16h7', 'M9 8h2'],
  settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  ],
  branches: [
    'M6 3v12',
    'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M18 9a9 9 0 0 1-9 9',
  ],
  students: ['M22 9 12 4 2 9l10 5 10-5z', 'M6 11.2V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.8', 'M22 9v6'],
  staff: [
    'M16 20c0-2.5-2.2-4.5-5-4.5S6 17.5 6 20',
    'M11 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    'M17 11a3 3 0 0 0 0-6',
    'M21 20c0-2-1.3-3.7-3.2-4.3',
  ],
  revenue: ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
  pending: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  mail: ['M3 5h18v14H3z', 'M3 6l9 7 9-7'],
  shield: ['M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z', 'M9 12l2 2 4-4'],
  logout: ['M9 21H5V3h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  plus: ['M12 5v14', 'M5 12h14'],
  sparkle: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  school: ['M2 9l10-5 10 5-10 5z', 'M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5', 'M22 9v6'],
  coaching: ['M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z', 'M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21c0-4 3.6-7 8-7s8 3 8 7'],
  card: ['M3 6h18v12H3z', 'M3 10h18', 'M7 15h4'],
  modules: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  check: ['M5 12l5 5 9-10'],
  link: ['M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1', 'M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1'],
  database: [
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z',
    'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6',
    'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  ],
  rocket: [
    'M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2',
    'M9 15l-3-3c1-4 4.5-8.5 13-9-.5 8.5-5 12-9 13z',
    'M15 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  ],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  back: ['M19 12H5', 'M11 6l-6 6 6 6'],
  pulse: ['M3 12h4l3-8 4 16 3-8h4'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
};

export function Icon({ name, size = 20, className }) {
  const paths = PATHS[name] ?? PATHS.sparkle;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** Brand mark, same as the institute portal: a mortarboard with a north star. */
export function LogoMark({ size = 40 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ns-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fbbf24" />
          <stop offset="1" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="13" fill="url(#ns-logo)" />
      <path d="M24 13 8 20.5 24 28l16-7.5z" fill="#1e1b4b" />
      <path d="M14 24v6.5c0 2.6 4.5 4.5 10 4.5s10-1.9 10-4.5V24l-10 4.7z" fill="#1e1b4b" opacity=".85" />
      <path d="M39 21v8" stroke="#1e1b4b" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M36.5 8.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z" fill="#fff" />
    </svg>
  );
}

/** Sign-in illustration: a campus network — institutes linked to one console. */
export function PlatformIllustration() {
  return (
    <svg className="learning-art" viewBox="0 0 420 280" role="img" aria-label="Schools connected to one console">
      <ellipse cx="210" cy="258" rx="170" ry="16" fill="#000" opacity=".18" />
      <path d="M70 140c0-70 70-115 150-105s140 55 130 125-80 95-160 90S70 210 70 140z" fill="#fff" opacity=".07" />
      {/* links */}
      <path
        d="M210 150 95 92M210 150l120-62M210 150 92 212M210 150l122 60"
        stroke="#a5b4fc"
        strokeWidth="2.5"
        strokeDasharray="6 7"
        strokeLinecap="round"
      />
      {/* console */}
      <rect x="150" y="104" width="120" height="86" rx="12" fill="#fff" />
      <rect x="150" y="104" width="120" height="20" rx="12" fill="#eef2ff" />
      <circle cx="164" cy="114" r="3.5" fill="#f472b6" />
      <circle cx="176" cy="114" r="3.5" fill="#fbbf24" />
      <circle cx="188" cy="114" r="3.5" fill="#34d399" />
      <rect x="166" y="158" width="14" height="20" rx="3" fill="#a5b4fc" />
      <rect x="186" y="146" width="14" height="32" rx="3" fill="#818cf8" />
      <rect x="206" y="138" width="14" height="40" rx="3" fill="#6366f1" />
      <rect x="226" y="150" width="14" height="28" rx="3" fill="#fbbf24" />
      {/* institutes */}
      {[
        [95, 92, '#f59e0b'],
        [330, 88, '#34d399'],
        [92, 212, '#818cf8'],
        [332, 210, '#f472b6'],
      ].map(([x, y, color]) => (
        <g key={x + '-' + y} transform={`translate(${x - 30} ${y - 28})`}>
          <path d="M30 0 0 16h60z" fill={color} />
          <rect x="6" y="16" width="48" height="34" rx="3" fill="#fff" />
          <rect x="13" y="24" width="8" height="10" rx="1.5" fill="#c7d2fe" />
          <rect x="39" y="24" width="8" height="10" rx="1.5" fill="#c7d2fe" />
          <rect x="25" y="32" width="10" height="18" rx="1.5" fill={color} />
        </g>
      ))}
      <path d="M210 40l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#fde68a" />
      <circle cx="380" cy="150" r="4" fill="#f472b6" />
      <circle cx="40" cy="150" r="3" fill="#34d399" />
    </svg>
  );
}
