import React, { useEffect, useState } from 'react';

import { createSession, request } from './api.js';
import { humanize } from './format.js';
import { AcademicsPage } from './pages/academics.jsx';
import { Icon, LearningIllustration, LogoMark } from './icons.jsx';
import { AdmissionsPage } from './pages/admissions.jsx';
import { EnquiriesPage } from './pages/enquiries.jsx';
import { AttendancePage } from './pages/attendance.jsx';
import { BranchesPage } from './pages/branches.jsx';
import { CalendarPage } from './pages/calendar.jsx';
import { CertificatesPage } from './pages/certificates.jsx';
import { DocumentsPage } from './pages/documents.jsx';
import { ExamsPage } from './pages/exams.jsx';
import { FeesPage } from './pages/fees.jsx';
import { PublicResults } from './pages/public-results.jsx';
import { StudentExam } from './pages/student-exam.jsx';
import { HomeworkPage } from './pages/homework.jsx';
import { MyLeavesPage } from './pages/my-leaves.jsx';
import { NoticesPage } from './pages/notices.jsx';
import { OverviewPage } from './pages/overview.jsx';
import { ProfilePage } from './pages/profile.jsx';
import { PromotionPage } from './pages/promotion.jsx';
import { SettingsPage } from './pages/settings.jsx';
import { SetupPage } from './pages/setup.jsx';
import { StaffAttendancePage } from './pages/staff-attendance.jsx';
import { StaffCheckInPage } from './pages/staff-checkin.jsx';
import { StudentsPage } from './pages/students.jsx';
import { TeachersPage } from './pages/teachers.jsx';
import { TimetablePage } from './pages/timetable.jsx';
import { UsersPage } from './pages/users.jsx';
import { P, can } from './permissions.js';
import { siteHost } from './site-address.js';
import { initialsOf, sitePaths, useInstituteSite } from './site.js';
import { ErrorLine } from './ui.jsx';
import './styles.css';

// Student and parent accounts have their own pages (/student); the staff portal lists staff memberships only.
const NON_STAFF_ROLES = ['STUDENT', 'PARENT'];
const staffMemberships = (client) =>
  client.memberships.filter((m) => m.member_status === 'ACTIVE' && !NON_STAFF_ROLES.includes(m.role_code));

/** Navigation entries; each is shown only when its module(s) are ENABLED and the user holds a permission. */
const PAGES = [
  { key: 'overview', title: 'Overview', icon: '◈', component: OverviewPage },
  {
    key: 'students',
    group: 'academics',
    title: 'Students',
    icon: '◉',
    module: 'students',
    anyOf: [P.MANAGE_STUDENTS, P.VIEW_STUDENTS, P.VIEW_CLASSES],
    component: StudentsPage,
  },
  {
    key: 'enquiries',
    group: 'academics',
    title: 'Enquiries',
    icon: '☏',
    module: 'admissions',
    anyOf: [P.MANAGE_ADMISSIONS],
    component: EnquiriesPage,
  },
  {
    key: 'admissions',
    group: 'academics',
    title: 'Admissions',
    icon: '✚',
    module: 'admissions',
    anyOf: [P.MANAGE_ADMISSIONS],
    component: AdmissionsPage,
  },
  {
    key: 'teachers',
    group: 'academics',
    title: 'Teachers',
    icon: '◆',
    module: 'teachers',
    anyOf: [P.MANAGE_TEACHERS],
    component: TeachersPage,
  },
  {
    key: 'academics',
    group: 'academics',
    title: 'Classes & batches',
    icon: '▤',
    module: 'academics',
    anyOf: [P.MANAGE_ACADEMICS, P.VIEW_CLASSES, P.MANAGE_STUDENTS],
    component: AcademicsPage,
  },
  {
    key: 'timetable',
    group: 'academics',
    title: 'Timetable',
    icon: '▦',
    module: ['academics', 'timetable'],
    anyOf: [P.MANAGE_ACADEMICS, P.VIEW_CLASSES, P.MANAGE_STUDENTS],
    component: TimetablePage,
  },
  {
    key: 'calendar',
    group: 'academics',
    title: 'Calendar',
    icon: '☼',
    module: ['academics', 'timetable'],
    component: CalendarPage,
  },
  {
    key: 'homework',
    group: 'academics',
    title: 'Homework',
    icon: '✍',
    module: ['academics', 'assignments'],
    anyOf: [P.MANAGE_ACADEMICS, P.MANAGE_ASSIGNMENTS, P.VIEW_CLASSES, P.MANAGE_STUDENTS],
    component: HomeworkPage,
  },
  {
    key: 'exams',
    group: 'academics',
    title: 'Exams & results',
    icon: '✓',
    module: ['academics', 'examinations'],
    anyOf: [P.CREATE_EXAMS, P.EVALUATE_EXAMS],
    component: ExamsPage,
  },
  {
    key: 'certificates',
    group: 'academics',
    title: 'Certificates',
    icon: '✉',
    module: 'documents',
    anyOf: [P.DOCUMENTS_ISSUE, P.DOCUMENTS_APPROVE],
    component: CertificatesPage,
  },
  {
    key: 'notices',
    group: 'academics',
    title: 'Notice board',
    icon: '✎',
    module: 'notifications',
    anyOf: [P.MANAGE_NOTIFICATIONS, P.MANAGE_ACADEMICS, P.SEND_CLASS_ANNOUNCEMENTS],
    component: NoticesPage,
  },
  {
    key: 'promotion',
    group: 'academics',
    title: 'Promotion & roll numbers',
    icon: '⇪',
    module: 'students',
    anyOf: [P.MANAGE_STUDENTS],
    component: PromotionPage,
  },
  {
    key: 'attendance',
    group: 'academics',
    title: 'Attendance',
    icon: '✓',
    module: 'student_attendance',
    anyOf: [P.MANAGE_STUDENTS, P.MARK_ATTENDANCE],
    component: AttendancePage,
  },
  {
    key: 'check-in',
    title: 'Check in',
    icon: '⌖',
    module: 'staff_attendance',
    anyOf: [P.STAFF_SELF_CHECKIN],
    component: StaffCheckInPage,
  },
  {
    key: 'staff-attendance',
    group: 'academics',
    title: 'Staff attendance',
    icon: '◎',
    module: 'staff_attendance',
    anyOf: [P.MANAGE_STAFF_ATTENDANCE, P.APPROVE_STAFF_CORRECTIONS, P.VIEW_STAFF_EVIDENCE],
    component: StaffAttendancePage,
  },
  {
    key: 'fees',
    group: 'finance',
    title: 'Fees',
    icon: '₹',
    module: 'fees',
    anyOf: [P.MANAGE_FEES],
    component: FeesPage,
  },
  {
    key: 'profile',
    group: 'configuration',
    title: 'Institution profile',
    icon: '▣',
    anyOf: [P.MANAGE_PROFILE],
    component: ProfilePage,
  },
  {
    key: 'branches',
    group: 'configuration',
    title: 'Branches',
    icon: '⌂',
    anyOf: [P.MANAGE_BRANCHES],
    component: BranchesPage,
  },
  {
    key: 'users',
    group: 'configuration',
    title: 'Users & access',
    icon: '☷',
    anyOf: [P.MANAGE_USERS],
    component: UsersPage,
  },
  {
    key: 'documents',
    group: 'configuration',
    title: 'Documents & signatures',
    icon: '✎',
    anyOf: [P.MANAGE_PROFILE],
    component: DocumentsPage,
  },
  {
    key: 'setup',
    group: 'configuration',
    title: 'Setup checklist',
    icon: '☑',
    anyOf: [P.MANAGE_PROFILE],
    component: SetupPage,
  },
  { key: 'my-leaves', title: 'My leave', icon: '◷', module: 'teachers', role: 'TEACHER', component: MyLeavesPage },
  { key: 'settings', group: 'configuration', title: 'Settings', icon: '⚙', component: SettingsPage },
];

/** Collapsible navigation groups; pages without a group sit at the top. */
const GROUPS = [
  ['academics', 'Academics & people'],
  ['finance', 'Finance'],
  ['configuration', 'Configuration'],
];

const visiblePages = (context) =>
  PAGES.filter(
    (page) =>
      [].concat(page.module ?? []).every((m) => context.modules?.[m] === 'ENABLED') &&
      (!page.anyOf || can(context, ...page.anyOf)) &&
      (!page.role || context.roleCode === page.role),
  );

function Brand({ subtitle = 'Institute' }) {
  return (
    <div className="brand">
      <LogoMark size={42} />
      <div>
        Northstar<small>{subtitle}</small>
      </div>
    </div>
  );
}

/** The institute's own sign-in pages (/<web-address>): its name instead of the product pitch. */
function SiteCopy({ institute, audience }) {
  return (
    <div className="sign-copy site-copy">
      <span className="site-badge">
        <span className="site-initials" aria-hidden="true">
          {initialsOf(institute.name)}
        </span>
        {institute.type === 'SCHOOL' ? 'School' : 'Coaching institute'}
      </span>
      <h1>
        Welcome to <em>{institute.name}</em>
      </h1>
      <p>
        {audience === 'activate'
          ? 'Set your password once, then sign in any time with your email.'
          : 'Sign in to your workspace: classes, attendance, homework, exams and fees in one place.'}
      </p>
    </div>
  );
}

function AuthLayout({ children, institute, audience }) {
  return (
    <main className={'sign-in' + (institute ? ' on-site' : '')}>
      <div className="sign-art">
        <Brand subtitle="Schools & coaching institutes" />
        {institute ? (
          <SiteCopy institute={institute} audience={audience} />
        ) : (
          <div className="sign-copy">
            <span className="eyebrow">
              <Icon name="sparkle" size={16} /> Your campus, organised
            </span>
            <h1>
              Where every class <em>runs smoothly.</em>
            </h1>
            <p>
              Admissions, attendance, timetables, homework and fees for schools and coaching institutes, in one place.
            </p>
            <ul className="feature-chips">
              <li>
                <Icon name="attendance" size={16} /> Attendance
              </li>
              <li>
                <Icon name="homework" size={16} /> Homework
              </li>
              <li>
                <Icon name="timetable" size={16} /> Timetable
              </li>
              <li>
                <Icon name="fees" size={16} /> Fees
              </li>
            </ul>
          </div>
        )}
        <LearningIllustration />
      </div>
      <div className="sign-panel">{children}</div>
    </main>
  );
}

function SignIn({ onSignIn, institute }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const { email, password } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const { data } = await request('/auth/login', { method: 'POST', body: { email, password, portal: 'institute' } });
      onSignIn(data);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout institute={institute}>
      <form onSubmit={submit}>
        <div className="form-intro">
          <h2>Welcome back</h2>
          <p>{institute ? `Staff sign-in for ${institute.name}.` : 'Sign in to your institute workspace.'}</p>
        </div>
        <label>
          Email
          <input type="email" name="email" autoComplete="username" required maxLength={254} />
        </label>
        <label>
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            minLength={8}
            maxLength={128}
            required
          />
        </label>
        <ErrorLine error={error} />
        <button className="primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="help">
          New here? Open the invitation link you received to set your password.
          {institute && (
            <>
              {' '}
              Student? <a href={sitePaths(institute.webAddress).student}>Open the student app</a>.
            </>
          )}
        </p>
      </form>
    </AuthLayout>
  );
}

/**
 * Invitation links: /<web-address>/activate#token=... (the token stays in the fragment, never sent to
 * servers). After the password is set, the page points to the right sign-in: staff portal or student app.
 */
function Activate({ institute }) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  async function submit(event) {
    event.preventDefault();
    const { password, confirm } = Object.fromEntries(new FormData(event.currentTarget));
    if (password !== confirm) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { data } = await request('/auth/invitations/accept', { method: 'POST', body: { token, password } });
      // Drop the used token from the address bar and history.
      history.replaceState(null, '', location.pathname);
      setDone(data);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout institute={institute} audience="activate">
      {done ? (
        <div className="panel-form activated">
          <span className="done-mark" aria-hidden="true">
            ✓
          </span>
          <h2>You’re all set</h2>
          <p>Your password is saved. Sign in with your email and the new password.</p>
          <a
            className="button primary"
            href={sitePaths(done.webAddress)[done.portal === 'student' ? 'student' : 'staff']}
          >
            {done.portal === 'student' ? 'Open the student app' : 'Sign in'}
          </a>
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="form-intro">
            <h2>Set your password</h2>
            <p>{institute ? `You’ve been invited to ${institute.name}.` : 'Finish activating your account.'}</p>
          </div>
          {!/^[0-9a-f]{64}$/.test(token) && (
            <ErrorLine error="This invitation link is incomplete. Open the full link again, or ask for a new one." />
          )}
          <label>
            New password
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={10}
              maxLength={128}
              required
            />
          </label>
          <label>
            Confirm password
            <input type="password" name="confirm" autoComplete="new-password" minLength={10} maxLength={128} required />
          </label>
          <p className="help">At least 10 characters, with a letter and a number.</p>
          <ErrorLine error={error} />
          <button className="primary" disabled={busy || !/^[0-9a-f]{64}$/.test(token)}>
            {busy ? 'Activating…' : 'Set password'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

function InstitutePicker({ client, onPick }) {
  const usable = staffMemberships(client);
  const isStudent = client.memberships.some((m) => m.role_code === 'STUDENT');
  return (
    <AuthLayout>
      <div className="panel-form">
        <h2>Choose an institute</h2>
        {usable.length === 0 &&
          (isStudent ? (
            <p>
              Students sign in on the <a href="/student">student app</a>.
            </p>
          ) : (
            <p>Your account is not linked to an active institute yet.</p>
          ))}
        <ul className="picker">
          {usable.map((m) => (
            <li key={m.institute_id}>
              <button onClick={() => onPick(m.institute_id)}>
                <strong>{m.institute_name}</strong>
                <small>
                  {m.role_name} · {m.institute_code}
                </small>
              </button>
            </li>
          ))}
        </ul>
        <button onClick={() => client.logout()}>Sign out</button>
      </div>
    </AuthLayout>
  );
}

/** Shown when the member can work in more than one branch; "All branches" lists everything they may see. */
function BranchSwitcher({ context, onChange }) {
  if (context.branches.length === 0) return <small className="branch-note">No branch assigned yet</small>;
  if (context.branches.length === 1) return <small className="branch-note">{context.branches[0].name}</small>;
  return (
    <label className="branch-switcher">
      Branch
      <select value={context.selectedBranchId ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">All branches</option>
        {context.branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
            {b.status === 'ACTIVE' ? '' : ' (inactive)'}
          </option>
        ))}
      </select>
    </label>
  );
}

const NAV_STATE_KEY = 'northstar.institute.nav.collapsed';

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

function NavLink({ page, current }) {
  return (
    <a href={'#' + page.key} aria-current={page.key === current.key ? 'page' : undefined}>
      <Icon name={page.key} size={19} />
      {page.title}
    </a>
  );
}

/** Top-level pages, then one collapsible section per group; the group holding the open page stays expanded. */
function Navigation({ pages, current }) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(NAV_STATE_KEY)) ?? [];
    } catch {
      return [];
    }
  });
  const toggle = (group) => {
    const next = collapsed.includes(group) ? collapsed.filter((g) => g !== group) : [...collapsed, group];
    setCollapsed(next);
    localStorage.setItem(NAV_STATE_KEY, JSON.stringify(next));
  };
  return (
    <nav aria-label="Institute navigation">
      {pages
        .filter((p) => !p.group)
        .map((p) => (
          <NavLink key={p.key} page={p} current={current} />
        ))}
      {GROUPS.map(([group, title]) => {
        const members = pages.filter((p) => p.group === group);
        if (!members.length) return null;
        const open = !collapsed.includes(group) || members.some((p) => p.key === current.key);
        return (
          <div key={group} className="nav-group">
            <button
              type="button"
              className="nav-group-toggle"
              aria-expanded={open}
              aria-controls={'nav-' + group}
              onClick={() => toggle(group)}
            >
              {title}
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            </button>
            {open && (
              <div id={'nav-' + group}>
                {members.map((p) => (
                  <NavLink key={p.key} page={p} current={current} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

function Shell({ client, context, switchInstitute, switchBranch, refreshContext }) {
  const pages = visiblePages(context);
  const pageFromHash = () => pages.find((p) => p.key === location.hash.slice(1))?.key ?? 'overview';
  const [page, setPage] = useState(pageFromHash);
  useEffect(() => {
    const sync = () => setPage(pageFromHash());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  });
  const current = pages.find((p) => p.key === page) ?? pages[0];
  const Page = current.component;
  return (
    <div className="shell">
      <aside>
        <Brand subtitle={context.instituteName} />
        <BranchSwitcher context={context} onChange={switchBranch} />
        <Navigation pages={pages} current={current} />
        <div className="account">
          <span className="avatar" aria-hidden="true">
            {initials(client.user?.fullName)}
          </span>
          <div className="who">
            <strong>{client.user?.fullName}</strong>
            <small>
              {humanize(context.roleCode)} · {context.instituteCode}
            </small>
          </div>
          <div className="account-actions">
            {client.memberships.length > 1 && (
              <button onClick={switchInstitute}>
                <Icon name="switch" size={16} /> Switch
              </button>
            )}
            <button onClick={() => client.logout()}>
              <Icon name="logout" size={16} /> Sign out
            </button>
          </div>
        </div>
      </aside>
      <main className="workspace">
        <Page
          client={client}
          context={context}
          pageKeys={pages.map((p) => p.key)}
          navigate={(key) => (location.hash = key)}
          refreshContext={refreshContext}
        />
      </main>
    </div>
  );
}

function Portal({ client, institute }) {
  const memberships = staffMemberships(client);
  // On an institute's own address, open that institute directly.
  const own = institute && memberships.find((m) => m.institute_code === institute.code);
  const [instituteId, setInstituteId] = useState(
    own ? own.institute_id : !institute && memberships.length === 1 ? memberships[0].institute_id : null,
  );
  const [branchId, setBranchId] = useState(null);
  const [revision, setRevision] = useState(0);
  const [context, setContext] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!instituteId) return;
    client.selectInstitute(instituteId);
    client.selectBranch(branchId);
    setError('');
    client
      .call('/context')
      .then(({ data }) => setContext(data))
      .catch((failure) => setError(failure.message));
  }, [client, instituteId, branchId, revision]);

  const pickInstitute = (id) => {
    setContext(null);
    setBranchId(null);
    setInstituteId(id);
  };

  if (institute && !own)
    return (
      <AuthLayout institute={institute}>
        <div className="panel-form">
          <h2>Not a member here</h2>
          <p>This account is not on the staff of {institute.name}. Sign in with the email your institute invited.</p>
          <button className="primary" onClick={() => client.logout()}>
            Sign in with another account
          </button>
        </div>
      </AuthLayout>
    );
  if (!instituteId) return <InstitutePicker client={client} onPick={pickInstitute} />;
  if (error)
    return (
      <AuthLayout>
        <div className="panel-form">
          <h2>Can't open this institute</h2>
          <ErrorLine error={error} />
          <button onClick={() => pickInstitute(null)}>Back</button>
        </div>
      </AuthLayout>
    );
  if (!context) return <p className="empty">Loading…</p>;
  // Pages remount when the branch changes, so every list reloads for the new branch.
  return (
    <Shell
      key={context.selectedBranchId ?? 'all'}
      client={client}
      context={context}
      switchInstitute={() => pickInstitute(null)}
      switchBranch={(id) => {
        setContext(null);
        setBranchId(id);
      }}
      refreshContext={() => setRevision((r) => r + 1)}
    />
  );
}

/** One portal per route (see main.jsx): the staff portal on '/', the student app, public results and activation. */
export function InstituteApp({ route, webAddress = null }) {
  const [client, setClient] = useState(null);
  const site = useInstituteSite(webAddress);
  if (site.status === 'loading') return <p className="empty">Loading…</p>;
  if (site.status === 'missing')
    return (
      <AuthLayout>
        <div className="panel-form">
          <h2>No institute at this address</h2>
          <p>
            Check the link you were given. The address is usually the institute’s name, like{' '}
            {siteHost('sunrise-public-school')}.
          </p>
          <a className="button primary" href="/">
            Go to Northstar sign-in
          </a>
        </div>
      </AuthLayout>
    );
  const institute = site.institute;
  if (route === 'activate') return <Activate institute={institute} />;
  if (route === 'results') return <PublicResults />;
  if (route === 'student') return <StudentExam institute={institute} />;
  return client ? (
    <Portal client={client} institute={institute} />
  ) : (
    <SignIn
      institute={institute}
      onSignIn={(data) => setClient(createSession(data, (next) => !next && setClient(null)))}
    />
  );
}
