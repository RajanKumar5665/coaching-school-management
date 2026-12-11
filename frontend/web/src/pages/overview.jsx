import React from 'react';

import { BarList, Columns, dayPoints, monthPoints } from '../charts.jsx';
import { formatCount, formatDate, formatPaise, humanize } from '../format.js';
import { Icon } from '../icons.jsx';
import { P, can, isSchool } from '../permissions.js';
import { Loaded, Table, useResource } from '../ui.jsx';

const compactRupees = (paise) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact' }).format(
    Number(paise) / 100,
  );
const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

const TITLES = {
  INSTITUTE_OWNER: 'Super Admin dashboard',
  PRINCIPAL: 'Principal dashboard',
  BRANCH_ADMIN: 'Branch dashboard',
  ACCOUNTANT: 'Finance dashboard',
  ADMISSION_STAFF: 'Admissions dashboard',
};

// Each card gets the icon of the page it opens and a colour family, so the row reads at a glance.
const TONES = {
  students: 'indigo',
  teachers: 'violet',
  attendance: 'green',
  'staff-attendance': 'teal',
  homework: 'amber',
  admissions: 'pink',
  enquiries: 'sky',
  fees: 'emerald',
};

function Card({ title, value, detail, href, icon = href?.slice(1) ?? 'fees' }) {
  const body = (
    <>
      <span className="stat-top">
        <span className="stat-icon">
          <Icon name={icon} size={20} />
        </span>
        <span>{title}</span>
      </span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </>
  );
  const className = `stat tone-${TONES[icon] ?? 'indigo'}`;
  return href ? (
    <a className={className} href={href}>
      {body}
    </a>
  ) : (
    <div className={className}>{body}</div>
  );
}

const greeting = () => {
  const hour = Number(
    new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};
const todayLong = () =>
  new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date());

function Hero({ client, context, title, place }) {
  const firstName = client.user?.fullName?.split(/\s+/)[0];
  return (
    <header className="hero">
      <div className="hero-copy">
        <span className="hero-date">{todayLong()}</span>
        <h1>
          {greeting()}
          {firstName ? `, ${firstName}` : ''}
        </h1>
        <p>
          {title} · {context.instituteName} · {place}
        </p>
      </div>
      <svg className="hero-art" viewBox="0 0 220 140" aria-hidden="true" focusable="false">
        <circle cx="160" cy="40" r="60" fill="#fff" opacity=".08" />
        <circle cx="40" cy="130" r="40" fill="#fff" opacity=".06" />
        <rect x="70" y="78" width="110" height="18" rx="4" fill="#fbbf24" />
        <rect x="78" y="60" width="96" height="18" rx="4" fill="#a5b4fc" />
        <rect x="66" y="42" width="104" height="18" rx="4" fill="#6ee7b7" />
        <path d="M118 6 82 20l36 14 36-14z" fill="#1e1b4b" stroke="#c7d2fe" strokeWidth="1.5" />
        <path d="M102 27v8c0 4 7 7 16 7s16-3 16-7v-8l-16 7z" fill="#312e81" />
        <path d="M148 18v14" stroke="#fbbf24" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="148" cy="34" r="3" fill="#fbbf24" />
        <path d="M196 70l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fde68a" />
        <path d="M30 30l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z" fill="#c7d2fe" />
      </svg>
    </header>
  );
}

function Panel({ title, href, linkLabel, children }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>{title}</h2>
        {href && (
          <a className="button" href={href}>
            {linkLabel}
          </a>
        )}
      </header>
      {children}
    </section>
  );
}

/** Pages the member can open, so quick actions never lead to a refused page. */
const quickActions = (context, pageKeys) =>
  [
    ['students', 'Add or find a student'],
    ['enquiries', 'Follow up enquiries'],
    ['admissions', 'Review admissions'],
    ['attendance', 'Mark attendance'],
    ['homework', 'Set or review homework'],
    ['timetable', isSchool(context) ? 'View timetable' : 'View batch schedules'],
    ['fees', 'Collect a fee'],
    ['teachers', 'Manage teachers'],
    ['academics', isSchool(context) ? 'Classes and sections' : 'Courses and batches'],
  ].filter(([key]) => pageKeys.includes(key));

function SetupBanner({ setup }) {
  if (!setup || setup.complete) return null;
  return (
    <section className="setup-banner" aria-label="Setup progress">
      <div>
        <strong>
          Finish setting up: {setup.requiredDone} of {setup.requiredTotal} required steps done
        </strong>
        <div
          className="progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={setup.requiredTotal}
          aria-valuenow={setup.requiredDone}
        >
          <span style={{ width: `${percent(setup.requiredDone, setup.requiredTotal)}%` }} />
        </div>
        <p>Still to do: {setup.pending.map((item) => item.title).join(', ')}.</p>
      </div>
      <a className="button primary" href="#setup">
        Open checklist
      </a>
    </section>
  );
}

function Cards({ blocks, context }) {
  const cards = [];
  if (blocks.students) {
    cards.push(<Card key="s" title="Active students" value={formatCount(blocks.students.active)} href="#students" />);
  }
  if (blocks.teachers) {
    cards.push(
      <Card
        key="t"
        title="Teachers"
        value={formatCount(blocks.teachers.active)}
        detail={`${formatCount(blocks.teachers.onLeave)} on leave · ${formatCount(blocks.teachers.pendingLeaves)} leave requests`}
        href="#teachers"
      />,
    );
  }
  if (blocks.attendanceToday) {
    const a = blocks.attendanceToday;
    cards.push(
      <Card
        key="at"
        title="Student attendance today"
        value={a.marked ? `${percent(a.present + a.late, a.marked)}%` : 'Not marked'}
        detail={`${formatCount(a.present + a.late)} of ${formatCount(a.marked)} marked · ${formatCount(a.absent)} absent`}
        href="#attendance"
      />,
    );
  }
  if (blocks.staffToday) {
    const s = blocks.staffToday;
    cards.push(
      <Card
        key="st"
        title="Staff checked in today"
        value={formatCount(s.checked_in)}
        detail={`${formatCount(s.late)} late · ${formatCount(s.half_day)} half day`}
        href="#staff-attendance"
      />,
    );
  }
  if (blocks.homework) {
    const h = blocks.homework;
    cards.push(
      <Card
        key="hw"
        title="Homework to review"
        value={formatCount(h.toReview)}
        detail={`${formatCount(h.open)} open · ${formatCount(h.dueThisWeek)} due this week`}
        href="#homework"
      />,
    );
  }
  if (blocks.admissions) {
    cards.push(
      <Card key="a" title="Pending admissions" value={formatCount(blocks.admissions.pending)} href="#admissions" />,
    );
    const e = blocks.admissions.enquiries;
    if (e) {
      cards.push(
        <Card
          key="enq"
          title="Enquiry follow-ups due"
          value={formatCount(e.dueToday + e.overdue)}
          detail={`${formatCount(e.overdue)} overdue · ${formatCount(e.open)} open enquiries`}
          href="#enquiries"
        />,
      );
    }
  }
  if (blocks.feesThisMonth) {
    const f = blocks.feesThisMonth;
    cards.push(
      <Card
        key="fc"
        title="Collected this month"
        value={formatPaise(f.collectedPaise)}
        detail={`Refunded ${formatPaise(f.refundedPaise)}`}
      />,
      <Card
        key="fo"
        title="Outstanding fees"
        value={formatPaise(f.outstandingPaise)}
        detail={`${formatPaise(f.overduePaise)} overdue across ${formatCount(f.overdueInvoices)} invoices`}
        href={can(context, P.MANAGE_FEES) ? '#fees' : undefined}
      />,
    );
  }
  return cards.length ? <section className="stats">{cards}</section> : null;
}

function Charts({ blocks, context }) {
  const charts = [];
  if (blocks.attendanceTrend) {
    const rows = blocks.attendanceTrend.map((d) => ({ ...d, rate: percent(d.present, d.marked) }));
    charts.push(
      <Columns
        key="att"
        title="Attendance rate"
        subtitle="Students present or late, of those marked, last 14 days"
        points={dayPoints(rows, 'rate')}
        format={(v) => `${v}%`}
        valueLabel="Present"
        floor={100}
      />,
    );
  }
  if (blocks.groupAttendanceToday) {
    charts.push(
      <BarList
        key="grp"
        title={isSchool(context) ? 'Attendance by class today' : 'Attendance by batch today'}
        subtitle="Present or late, of those marked"
        items={blocks.groupAttendanceToday.map((g) => ({
          label: g.label,
          value: percent(g.present, g.marked),
          note: `${g.present}/${g.marked}`,
        }))}
        format={(v) => `${v}%`}
        max={100}
        empty="No attendance marked yet today."
      />,
    );
  }
  if (blocks.admissionTrend) {
    const total = blocks.admissionTrend.reduce((sum, m) => sum + m.count, 0);
    charts.push(
      <Columns
        key="adm"
        title="New admissions"
        subtitle={`${formatCount(total)} students admitted in the last 12 months`}
        points={monthPoints(blocks.admissionTrend, 'count')}
        format={formatCount}
        valueLabel="Students"
      />,
    );
  }
  if (blocks.strength) {
    charts.push(
      <BarList
        key="str"
        title={isSchool(context) ? 'Students by class' : 'Students by course'}
        subtitle="Active students"
        items={blocks.strength}
        format={formatCount}
        empty="No active students yet."
      />,
    );
  }
  if (blocks.branchStrength) {
    charts.push(
      <BarList
        key="br"
        title="Students by branch"
        subtitle="Active students in the branches you can see"
        items={blocks.branchStrength}
        format={formatCount}
      />,
    );
  }
  if (blocks.collectionTrend) {
    const total = blocks.collectionTrend.reduce((sum, m) => sum + Number(m.amount_paise), 0);
    charts.push(
      <Columns
        key="fee"
        title="Fee collection"
        subtitle={`${formatPaise(total)} received in the last 6 months`}
        points={monthPoints(blocks.collectionTrend, 'amount_paise')}
        format={compactRupees}
        valueLabel="Amount"
        floor={100000}
      />,
    );
  }
  return charts.length ? <section className="chart-grid">{charts}</section> : null;
}

function Lists({ blocks }) {
  return (
    <div className="dashboard-lists">
      {blocks.myPeriodsToday && (
        <Panel title="My periods today" href="#timetable" linkLabel="My timetable">
          <Table
            columns={[
              { key: 'startsAt', title: 'Time', render: (_, p) => `${p.startsAt}–${p.endsAt}` },
              { key: 'subjectName', title: 'Subject' },
              { key: 'groupName', title: 'Class' },
              { key: 'room', title: 'Room', render: (v) => v ?? '—' },
            ]}
            rows={blocks.myPeriodsToday}
            empty="No periods today."
          />
        </Panel>
      )}
      {blocks.upcomingEvents && (
        <Panel title="Coming up in 30 days" href="#calendar" linkLabel="Calendar">
          <Table
            columns={[
              {
                key: 'startsOn',
                title: 'When',
                render: (_, e) =>
                  e.startsOn === e.endsOn
                    ? formatDate(e.startsOn)
                    : `${formatDate(e.startsOn)} – ${formatDate(e.endsOn)}`,
              },
              { key: 'title', title: 'What' },
              { key: 'kind', title: 'Type', render: humanize },
              { key: 'branchName', title: 'Branch', render: (v) => v ?? 'All branches' },
            ]}
            rows={blocks.upcomingEvents}
            empty="Nothing on the calendar."
          />
        </Panel>
      )}
      {blocks.recentAdmissions && (
        <Panel title="Recent admissions" href="#students" linkLabel="All students">
          <Table
            columns={[
              { key: 'student_code', title: 'Code' },
              { key: 'full_name', title: 'Student' },
              { key: 'group_name', title: 'Class / course', render: (v) => v ?? '—' },
              { key: 'admission_date', title: 'Admitted', render: formatDate },
            ]}
            rows={blocks.recentAdmissions}
            empty="No students yet."
          />
        </Panel>
      )}
      {blocks.pendingAdmissions && (
        <Panel title="Admission requests waiting" href="#admissions" linkLabel="Review">
          <Table
            columns={[
              { key: 'full_name', title: 'Applicant' },
              { key: 'group_name', title: 'Applying for', render: (v) => v ?? '—' },
              { key: 'source', title: 'Source', render: humanize },
              { key: 'created_at', title: 'Received', render: formatDate },
            ]}
            rows={blocks.pendingAdmissions}
            empty="No requests waiting."
          />
        </Panel>
      )}
      {blocks.overdueInvoices && (
        <Panel title="Overdue fees" href="#fees" linkLabel="Open fees">
          <Table
            columns={[
              { key: 'invoice_number', title: 'Invoice' },
              { key: 'student_name', title: 'Student' },
              { key: 'due_date', title: 'Due', render: formatDate },
              { key: 'balance_paise', title: 'Balance', render: formatPaise },
            ]}
            rows={blocks.overdueInvoices}
            empty="Nothing overdue."
          />
        </Panel>
      )}
      {blocks.recentActivity && (
        <Panel title="Recent activity">
          <Table
            columns={[
              { key: 'action', title: 'What happened', render: humanize },
              { key: 'resource_type', title: 'Record', render: humanize },
              { key: 'created_at', title: 'When', render: formatDate },
            ]}
            rows={blocks.recentActivity}
            empty="No changes recorded yet."
          />
        </Panel>
      )}
    </div>
  );
}

/**
 * Role-adaptive dashboard: the server returns only the blocks this member may see for the enabled modules and
 * the selected branch, so the same page becomes the Super Admin, Principal or branch dashboard.
 */
export function OverviewPage({ client, context, pageKeys = [] }) {
  const resource = useResource(client, '/dashboard');
  const branch = context.branches.find((b) => b.id === context.selectedBranchId);
  return (
    <>
      <Hero
        client={client}
        context={context}
        title={TITLES[context.roleCode] ?? 'Dashboard'}
        place={branch ? branch.name : 'All branches'}
      />
      <Loaded resource={resource} what="your dashboard">
        {({ blocks }) => {
          const actions = quickActions(context, pageKeys);
          const hasContent = Object.keys(blocks).length > 0;
          return (
            <>
              <SetupBanner setup={blocks.setup} />
              {(blocks.session !== undefined || actions.length > 0) && (
                <section className="quick-actions" aria-label="Quick actions">
                  {blocks.session !== undefined && (
                    <span className="session-chip">
                      {blocks.session ? `Session ${blocks.session.name}` : 'No current academic session'}
                    </span>
                  )}
                  {actions.map(([key, title]) => (
                    <a key={key} className="button quick" href={'#' + key}>
                      <Icon name={key} size={17} />
                      {title}
                    </a>
                  ))}
                </section>
              )}
              <Cards blocks={blocks} context={context} />
              <Charts blocks={blocks} context={context} />
              <Lists blocks={blocks} />
              {!hasContent && (
                <p className="empty">Nothing to summarise for your role yet. Use the menu to get started.</p>
              )}
            </>
          );
        }}
      </Loaded>
    </>
  );
}
