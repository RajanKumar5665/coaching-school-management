import React, { useEffect, useState } from 'react';
import { BarList, MonthlyColumns } from './charts.jsx';
import { Icon } from './icons.jsx';
import { Table, count, label, money } from './ui.jsx';

const rupees = (paise) => money.format(Number(paise) / 100);
const compactRupees = (paise) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact' }).format(
    Number(paise) / 100,
  );
const number = (value) => count.format(value);

/**
 * Counts a formatted figure up from zero ("₹1.2L", "1,204", "86%"): the number part animates, the rest
 * stays. Without motion (reduced-motion setting) the final value shows at once.
 */
function CountUp({ value }) {
  const text = String(value);
  const match = /^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(text);
  const target = match ? Number(match[2].replaceAll(',', '')) : null;
  const [shown, setShown] = useState(() =>
    target == null || matchMedia('(prefers-reduced-motion: reduce)').matches ? text : null,
  );
  useEffect(() => {
    if (target == null || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(text);
      return undefined;
    }
    const decimals = (match[2].split('.')[1] ?? '').length;
    const grouped = match[2].includes(',');
    const format = (n) =>
      grouped
        ? new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(n)
        : n.toFixed(decimals);
    const start = performance.now();
    const duration = 900;
    let frame;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(t < 1 ? match[1] + format(target * eased) + match[3] : text);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text]);
  return <>{shown ?? match?.[1] + '0' + match?.[3]}</>;
}

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

// Each metric has its own icon and colour family so the row reads at a glance.
function Metric({ title, value, detail, icon, tone }) {
  return (
    <article className={'metric tone-' + tone}>
      <span className="metric-icon">
        <Icon name={icon} size={20} />
      </span>
      <p>{title}</p>
      <strong>
        <CountUp value={value} />
      </strong>
      {detail && <small>{detail}</small>}
    </article>
  );
}

function Panel({ title, action, children, className = '' }) {
  return (
    <section className={'panel ' + className}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

// Health of one tenant store, always as icon + words (never colour alone).
function Health({ healthy }) {
  if (healthy === null) return <span className="health checking">◌ Checking</span>;
  return healthy ? <span className="health good">✓ Reachable</span> : <span className="health bad">✕ Unreachable</span>;
}

/** The vendor dashboard: everything comes from GET /dashboard (real data only). */
export function Dashboard({ data, navigate, quickCreate, refresh, operatorName }) {
  const { metrics: m, charts, databases, tables } = data;
  const months = (list, key) => list.map((point) => ({ month: point.month, value: Number(point[key]) }));
  const moduleItems = charts.moduleUsage.map((item) => ({
    label: item.label,
    value: item.value,
    note: item.state === 'COMING_SOON' ? 'coming soon' : undefined,
  }));

  return (
    <>
      <section className="dash-hero">
        <div>
          <span className="dash-date">
            {new Date().toLocaleDateString('en-IN', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}
          </span>
          <h2>
            {greeting()}
            {operatorName ? `, ${operatorName.split(' ')[0]}` : ''}
          </h2>
          <p>
            {number(m.totalInstitutes)} institutes · {number(m.activeSubscriptions)} active subscriptions ·{' '}
            {rupees(m.mrrPaise)} monthly revenue
          </p>
        </div>
        <button className="hero-cta" onClick={quickCreate}>
          ＋ Onboard institute
        </button>
      </section>
      <section className="quick-actions" aria-label="Quick actions">
        <button onClick={() => navigate('institutes')}>All institutes</button>
        <button onClick={() => navigate('subscriptions')}>Manage subscriptions</button>
        <button onClick={() => navigate('plans')}>Edit plans</button>
        <button onClick={() => navigate('announcements')}>Publish announcement</button>
        <button onClick={() => navigate('support-tickets')}>Open support queue</button>
      </section>

      <section className="metrics" aria-label="Platform metrics">
        <Metric
          icon="institutes"
          tone="indigo"
          title="Institutes"
          value={number(m.totalInstitutes)}
          detail={`${number(m.activeInstitutes)} active · ${number(m.suspendedInstitutes)} suspended`}
        />
        <Metric
          icon="branches"
          tone="violet"
          title="Branches"
          value={number(m.totalBranches)}
          detail={`${number(m.activeBranches)} active`}
        />
        <Metric icon="students" tone="sky" title="Students" value={number(m.totalStudents)} />
        <Metric icon="staff" tone="teal" title="Staff accounts" value={number(m.totalStaff)} />
        <Metric
          icon="subscriptions"
          tone="green"
          title="Active subscriptions"
          value={number(m.activeSubscriptions)}
          detail={`${number(m.trialSubscriptions)} trial · ${number(m.graceSubscriptions)} in grace`}
        />
        <Metric icon="revenue" tone="emerald" title="Monthly recurring revenue" value={rupees(m.mrrPaise)} />
        <Metric
          icon="pending"
          tone="amber"
          title="Pending payments"
          value={rupees(m.pendingPaymentPaise)}
          detail={`${number(m.pendingPaymentOrders)} open orders`}
        />
        <Metric icon="mail" tone="pink" title="Awaiting owner activation" value={number(m.awaitingActivation)} />
      </section>

      <section className="chart-grid" aria-label="Trends">
        <MonthlyColumns title="New institutes" points={months(charts.instituteGrowth, 'count')} format={number} />
        <MonthlyColumns
          title="Captured revenue"
          points={months(charts.revenue, 'amountPaise')}
          format={compactRupees}
          valueLabel="Amount"
          floor={100000}
        />
        <MonthlyColumns title="New branches" points={months(charts.branchGrowth, 'count')} format={number} />
        <BarList
          title="Institute status"
          items={charts.activation}
          format={number}
          subtitle={`${number(m.totalInstitutes)} institutes`}
        />
        <BarList
          title="Subscriptions by status"
          items={charts.subscriptions.map((s) => ({ label: label(s.label), value: s.value }))}
          format={number}
          subtitle="Latest subscription of each institute"
        />
        <BarList title="Institute types" items={charts.instituteTypes} format={number} />
        <BarList
          title="Module usage"
          items={moduleItems}
          format={number}
          subtitle={`${number(m.enabledModules)} module switches enabled`}
        />
        <Panel
          title="Databases"
          className="chart"
          action={
            databases.checking > 0 && (
              <button onClick={refresh} title="Counts from dedicated databases arrive in the background">
                Refresh
              </button>
            )
          }
        >
          <div className="db-summary">
            <p>
              <strong>{number(databases.shared)}</strong> shared · <strong>{number(databases.dedicated.length)}</strong>{' '}
              dedicated · <strong>{number(databases.unhealthy)}</strong> need attention
            </p>
            {databases.checking > 0 && (
              <p className="muted">
                {number(databases.checking)} dedicated databases are still being checked; their branch and student
                counts are not in the totals yet.
              </p>
            )}
          </div>
          {databases.dedicated.length ? (
            <Table
              columns={{ name: 'Institute', health: 'Health', branches: 'Branches', students: 'Students' }}
              rows={databases.dedicated.slice(0, 8).map((d) => ({
                id: d.instituteId,
                name: d.name,
                health: <Health healthy={d.healthy} />,
                branches: d.branches,
                students: d.students,
              }))}
            />
          ) : (
            <p className="empty">Every institute uses the shared database.</p>
          )}
        </Panel>
      </section>

      <div className="dashboard-tables">
        <Panel title="Needs attention" action={<button onClick={() => navigate('institutes')}>View institutes</button>}>
          <Table
            columns={{ name: 'Institute', code: 'Code', reason: 'Reason' }}
            rows={tables.attention.map((row, index) => ({ ...row, key: row.instituteId + index }))}
          />
        </Panel>
        <Panel title="Awaiting owner activation">
          <Table
            columns={{ name: 'Institute', code: 'Code', type: 'Type', invited_at: 'Invited' }}
            rows={tables.awaitingActivation}
          />
        </Panel>
        <Panel
          title="Lapsed subscriptions"
          action={<button onClick={() => navigate('subscriptions')}>View subscriptions</button>}
        >
          <Table
            columns={{ name: 'Institute', plan_name: 'Plan', status: 'Status', ends_at: 'Ended' }}
            rows={tables.lapsedSubscriptions.map((row) => ({ ...row, key: row.institute_id }))}
          />
        </Panel>
        <Panel title="Recent institutes" action={<button onClick={() => navigate('institutes')}>View all</button>}>
          <Table
            columns={{
              name: 'Institute',
              code: 'Code',
              type: 'Type',
              status: 'Status',
              database_mode: 'Database',
              created_at: 'Created',
            }}
            rows={tables.recentInstitutes}
          />
        </Panel>
        <Panel
          title="Recent vendor activity"
          action={<button onClick={() => navigate('audit-logs')}>View audit log</button>}
        >
          <Table
            columns={{ action: 'Action', institute_name: 'Institute', resource_type: 'Resource', created_at: 'Time' }}
            rows={tables.recentActivity}
          />
        </Panel>
      </div>
    </>
  );
}
