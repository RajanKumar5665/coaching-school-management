import React from 'react';

// In-house line icons (24px grid, 1.8 stroke, currentColor) — no icon library.
const PATHS = {
  overview: ['M3 3h7v9H3z', 'M14 3h7v5h-7z', 'M14 12h7v9h-7z', 'M3 16h7v5H3z'],
  students: ['M22 9 12 4 2 9l10 5 10-5z', 'M6 11.2V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.8', 'M22 9v6'],
  enquiries: ['M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M8 9h8', 'M8 13h5'],
  admissions: ['M15 19c0-2.8-2.7-5-6-5s-6 2.2-6 5', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M19 8v6', 'M16 11h6'],
  teachers: ['M3 4h18v12H3z', 'M7 20l2-4', 'M17 20l-2-4', 'M8 9h5', 'M8 12h8'],
  academics: ['M2 5.5C4.5 4 8.5 4 12 6c3.5-2 7.5-2 10-.5V19c-2.5-1.5-6.5-1.5-10 .5-3.5-2-7.5-2-10-.5z', 'M12 6v13.5'],
  timetable: ['M4 5h16v15H4z', 'M4 10h16', 'M9 3v4', 'M15 3v4', 'M8 14h2', 'M14 14h2', 'M8 17h2'],
  calendar: ['M4 5h16v15H4z', 'M4 10h16', 'M9 3v4', 'M15 3v4', 'M12 13v4', 'M10 15h4'],
  homework: ['M5 3h11l3 3v15H5z', 'M9 8h6', 'M9 12h6', 'M9 16h3', 'M16 3v3h3'],
  exams: ['M6 3h12v18H6z', 'M9 8l1.5 1.5L13 7', 'M9 14h6', 'M9 17h4', 'M15 8h0.5'],
  promotion: ['M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12z', 'M8.5 13.5 7 22l5-3 5 3-1.5-8.5'],
  attendance: ['M4 4h16v16H4z', 'M8 12l3 3 5-6'],
  'check-in': ['M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z', 'M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z'],
  'staff-attendance': ['M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z', 'M9.5 10l2 2 3.5-3.5'],
  fees: ['M3 6h18v13H3z', 'M3 10h18', 'M8 3h8', 'M16 15h2'],
  profile: ['M4 21V8l8-5 8 5v13', 'M9 21v-6h6v6', 'M10 10h4'],
  branches: ['M3 21h18', 'M5 21V9l7-5 7 5v12', 'M9 13h2', 'M13 13h2', 'M9 17h2', 'M13 17h2'],
  users: [
    'M16 20c0-2.5-2.2-4.5-5-4.5S6 17.5 6 20',
    'M11 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    'M17 11a3 3 0 0 0 0-6',
    'M21 20c0-2-1.3-3.7-3.2-4.3',
  ],
  documents: ['M6 3h9l4 4v14H6z', 'M14 3v5h5', 'M9 13h7', 'M9 17h5'],
  setup: ['M9 11l2 2 4-4', 'M5 4h14v16H5z', 'M9 17h6'],
  'my-leaves': ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  ],
  logout: ['M9 21H5V3h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  switch: ['M7 7h13l-3-3', 'M17 17H4l3 3'],
  sparkle: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  chart: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  rupee: ['M6 4h12', 'M6 9h12', 'M14 4c3 0 3 10-3 10H7l8 7'],
  bell: ['M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z', 'M10 20a2.2 2.2 0 0 0 4 0'],
  home: ['M3 11 12 4l9 7', 'M5 9.5V20h14V9.5', 'M10 20v-5h4v5'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  megaphone: ['M3 10v4h4l7 5V5L7 10z', 'M18 9a4 4 0 0 1 0 6'],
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

/** Brand mark: a mortarboard with a north star — learning, guided. */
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

/** Sign-in illustration: books, an open notebook, a pencil and a cap on a soft blob. */
export function LearningIllustration() {
  return (
    <svg className="learning-art" viewBox="0 0 420 300" role="img" aria-label="Books, a notebook and a graduation cap">
      <ellipse cx="210" cy="268" rx="170" ry="18" fill="#000" opacity=".18" />
      <path d="M70 150c0-70 70-120 150-110s140 60 130 130-80 100-160 95S70 220 70 150z" fill="#fff" opacity=".07" />
      {/* stacked books */}
      <rect x="60" y="214" width="170" height="30" rx="5" fill="#f59e0b" />
      <rect x="60" y="214" width="14" height="30" fill="#d97706" />
      <rect x="74" y="222" width="140" height="4" rx="2" fill="#fde68a" />
      <rect x="72" y="184" width="150" height="30" rx="5" fill="#818cf8" />
      <rect x="72" y="184" width="14" height="30" fill="#6366f1" />
      <rect x="86" y="192" width="122" height="4" rx="2" fill="#c7d2fe" />
      <rect x="56" y="154" width="160" height="30" rx="5" fill="#34d399" />
      <rect x="56" y="154" width="14" height="30" fill="#10b981" />
      <rect x="70" y="162" width="132" height="4" rx="2" fill="#a7f3d0" />
      {/* mortarboard on the books */}
      <path d="M136 102 70 128l66 26 66-26z" fill="#1e1b4b" stroke="#c7d2fe" strokeWidth="2" />
      <path d="M106 140v14c0 8 13.5 14 30 14s30-6 30-14v-14l-30 12z" fill="#312e81" />
      <path d="M190 132v28" stroke="#fbbf24" strokeWidth="3" strokeLinecap="round" />
      <circle cx="190" cy="163" r="5" fill="#fbbf24" />
      {/* open notebook */}
      <g transform="translate(250 150) rotate(-6)">
        <path d="M0 10c22-8 44-8 60 4v92c-16-12-38-12-60-4z" fill="#fff" />
        <path d="M120 10c-22-8-44-8-60 4v92c16-12 38-12 60-4z" fill="#eef2ff" />
        <path
          d="M10 30h40M10 44h40M10 58h32M70 30h40M70 44h36M70 58h40"
          stroke="#a5b4fc"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M72 76l8 8 16-18"
          stroke="#10b981"
          strokeWidth="4"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      {/* pencil */}
      <g transform="translate(300 90) rotate(35)">
        <rect width="16" height="90" rx="3" fill="#fbbf24" />
        <rect width="16" height="12" rx="3" fill="#f472b6" />
        <path d="M0 90h16l-8 18z" fill="#fde68a" />
        <path d="M5 101h6l-3 7z" fill="#1e1b4b" />
      </g>
      {/* sparkles */}
      <path d="M330 40l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#fde68a" />
      <path d="M60 70l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#c7d2fe" />
      <circle cx="380" cy="120" r="4" fill="#f472b6" />
      <circle cx="40" cy="120" r="3" fill="#34d399" />
    </svg>
  );
}
