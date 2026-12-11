import React, { useState } from 'react';

import { toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, formatPaise, humanize, todayInIndia } from '../format.js';
import { isSchool } from '../permissions.js';
import {
  Badge,
  ErrorLine,
  Facts,
  FormModal,
  Loaded,
  Modal,
  Pager,
  Table,
  cell,
  useAction,
  useResource,
} from '../ui.jsx';

// Phase 6 finance screens: dues, the printable student statement, recurring fees and fee categories.

const FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'].map((f) => ({ value: f, label: humanize(f) }));
const ENTRY_LABELS = {
  INVOICE: 'Invoice',
  DISCOUNT: 'Discount',
  LATE_FEE: 'Late fee',
  PAYMENT: 'Payment',
  REFUND: 'Refund',
  CANCELLATION: 'Cancelled',
};
const monthLabel = (period) =>
  period
    ? new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${period}T00:00:00Z`),
      )
    : '—';
const money = (v) => (Number(v) ? formatPaise(v) : '—');

/** Active categories as select options (all categories when `all`). */
export function useCategoryOptions(client, revision = 0, all = false) {
  const resource = useResource(client, '/fees/categories', revision);
  const rows = resource?.payload?.data ?? [];
  return toOptions(all ? rows : rows.filter((c) => c.isActive));
}

// Student statement --------------------------------------------------------------

export function Statement({ client, context, studentId, close }) {
  const resource = useResource(client, `/fees/students/${studentId}/ledger`);
  const institute = useResource(client, '/institution/profile');
  const profile = institute?.payload?.data;
  return (
    <Modal title="Fee statement" close={close} wide>
      <Loaded resource={resource} what="statement">
        {({ student, totals, entries }) => (
          <div className="statement" id="statement">
            <header>
              <div>
                <strong>{context.instituteName}</strong>
                {profile?.address && <small>{profile.address}</small>}
              </div>
              <div className="statement-meta">
                <span>Statement of account</span>
                <small>As on {formatDate(todayInIndia())}</small>
              </div>
            </header>
            <Facts
              items={[
                ['Student', `${student.fullName} · ${student.studentCode}`],
                ['Billed', formatPaise(totals.billedPaise)],
                ['Discounts', formatPaise(totals.discountPaise)],
                ['Late fees', formatPaise(totals.lateFeePaise)],
                ['Paid', formatPaise(totals.paidPaise)],
                ['Refunded', formatPaise(totals.refundedPaise)],
                ['Outstanding', formatPaise(totals.outstandingPaise)],
                ['Overdue', formatPaise(totals.overduePaise)],
              ]}
            />
            <div className="table-scroll">
              <Table
                columns={[
                  { key: 'date', title: 'Date', render: cell.date },
                  { key: 'type', title: 'Entry', render: (v) => ENTRY_LABELS[v] ?? humanize(v) },
                  { key: 'reference', title: 'Ref.' },
                  { key: 'description', title: 'Details' },
                  { key: 'debitPaise', title: 'Debit', render: money },
                  { key: 'creditPaise', title: 'Credit', render: money },
                  { key: 'balancePaise', title: 'Balance', render: cell.paise },
                ]}
                rows={entries.map((e, i) => ({ ...e, id: i }))}
                empty="Nothing billed to this student yet."
              />
            </div>
            <button className="no-print" onClick={() => window.print()}>
              Print statement
            </button>
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

// Dues -------------------------------------------------------------------------------

export function Dues({ client, context, studentPicker }) {
  const options = useAcademicOptions(client, context);
  const school = isSchool(context);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [statementFor, setStatementFor] = useState(null);
  const [picked, setPicked] = useState(null);
  const query = new URLSearchParams({ page, limit: 20 });
  if (search.trim()) query.set('search', search.trim());
  if (group) query.set(school ? 'standardId' : 'batchId', group);
  if (overdueOnly) query.set('overdueOnly', 'true');
  const resource = useResource(client, `/fees/dues?${query}`);
  const groups = school
    ? toOptions(options?.standards)
    : (options?.batches ?? []).map((b) => ({
        value: b.id,
        label: `${options.courses.find((c) => c.id === b.courseId)?.name ?? ''} – ${b.name}`,
      }));
  return (
    <>
      <div className="filters">
        <input
          type="search"
          aria-label="Search students"
          placeholder="Search name or code"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <select
          aria-label={school ? 'Class' : 'Batch'}
          value={group}
          onChange={(e) => {
            setGroup(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{school ? 'All classes' : 'All batches'}</option>
          {groups.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </select>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={(e) => {
              setOverdueOnly(e.target.checked);
              setPage(1);
            }}
          />{' '}
          Overdue only
        </label>
      </div>
      <Loaded resource={resource} what="dues">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'studentName', title: 'Student', render: (v, r) => `${v} · ${r.studentCode}` },
                { key: 'className', title: school ? 'Class' : 'Course / batch', render: (v) => v ?? '—' },
                { key: 'openInvoices', title: 'Open invoices' },
                { key: 'outstandingPaise', title: 'Outstanding', render: cell.paise },
                {
                  key: 'overduePaise',
                  title: 'Overdue',
                  render: (v) => (Number(v) ? <span className="overdue">{formatPaise(v)}</span> : '—'),
                },
                { key: 'oldestDueDate', title: 'Oldest due', render: cell.date },
              ]}
              rows={rows.map((r) => ({ ...r, id: r.studentId }))}
              actions={(row) => <button onClick={() => setStatementFor(row.studentId)}>Statement</button>}
              empty={overdueOnly ? 'No overdue fees.' : 'No dues. Every invoice is paid.'}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      <section className="panel statement-picker">
        <h2>Any student&apos;s statement</h2>
        {studentPicker(picked, (student) => {
          setPicked(student);
          if (student) setStatementFor(student.id);
        })}
      </section>
      {statementFor && (
        <Statement
          client={client}
          context={context}
          studentId={statementFor}
          close={() => {
            setStatementFor(null);
            setPicked(null);
          }}
        />
      )}
    </>
  );
}

// Recurring fees -------------------------------------------------------------------

const targetLabel = (r) =>
  r.standardName ??
  (r.batchName ? `${r.batchCourseName} – ${r.batchName}` : null) ??
  r.courseName ??
  'All active students';

function RecurringForm({ client, context, fee, close, done }) {
  const options = useAcademicOptions(client, context);
  const categories = useCategoryOptions(client);
  const school = isSchool(context);
  const editing = Boolean(fee);
  const targetFields = school
    ? [
        {
          name: 'standardId',
          label: 'Class',
          type: 'select',
          optional: true,
          placeholder: 'All active students',
          options: toOptions(options?.standards),
        },
      ]
    : [
        {
          name: 'courseId',
          label: 'Course',
          type: 'select',
          optional: true,
          placeholder: 'All active students',
          options: toOptions(options?.courses),
          resetOn: undefined,
        },
        {
          name: 'batchId',
          label: 'Batch',
          type: 'select',
          optional: true,
          placeholder: 'Whole course',
          visible: (v) => Boolean(v.courseId),
          optionsFor: (v) => toOptions((options?.batches ?? []).filter((b) => b.courseId === v.courseId)),
          resetOn: 'courseId',
          help: 'Students enrolled in the batch as an extra batch are billed too.',
        },
      ];
  const fields = [
    { name: 'name', label: 'Name', placeholder: 'Monthly tuition', max: 120 },
    { name: 'categoryId', label: 'Category', type: 'select', optional: true, options: categories },
    ...(editing ? [] : targetFields),
    { name: 'amountPaise', label: 'Amount per period (₹)', type: 'rupees' },
    ...(editing ? [] : [{ name: 'frequency', label: 'Billed', type: 'select', options: FREQUENCIES }]),
    {
      name: 'dueDay',
      label: 'Due on day',
      type: 'number',
      min: 1,
      max: 28,
      help: 'Day of the first month of each period (1–28).',
    },
    ...(editing
      ? []
      : [{ name: 'startMonth', label: 'First month', type: 'month', help: 'Months before this are never billed.' }]),
    { name: 'endMonth', label: 'Last month', type: 'month', optional: true, help: 'Leave empty to keep billing.' },
    { name: 'lateFeePaise', label: 'Late fee per overdue invoice (₹)', type: 'rupees', optional: true },
  ];
  const initial = editing
    ? {
        name: fee.name,
        categoryId: fee.categoryId ?? '',
        amountPaise: (Number(fee.amountPaise) / 100).toFixed(2),
        dueDay: String(fee.dueDay),
        endMonth: fee.endMonth?.slice(0, 7) ?? '',
        lateFeePaise: (Number(fee.lateFeePaise) / 100).toFixed(2),
      }
    : { frequency: 'MONTHLY', dueDay: '10', startMonth: todayInIndia().slice(0, 7) };
  return (
    <FormModal
      title={editing ? `Edit ${fee.name}` : 'New recurring fee'}
      description={
        editing
          ? 'Changes apply to periods billed from now on. Invoices already raised keep their amounts.'
          : 'Billed automatically every period to the chosen students. The class or batch, cadence and first month cannot change later.'
      }
      fields={fields}
      initial={initial}
      submitLabel={editing ? 'Save changes' : 'Create recurring fee'}
      close={close}
      onSubmit={async (payload, values) => {
        if (editing) {
          const body = { ...payload, version: fee.version };
          if (!values.categoryId) body.categoryId = null;
          if (!values.endMonth) body.endMonth = null;
          await client.call(`/fees/recurring/${fee.id}`, { method: 'PATCH', body });
          done('Recurring fee updated.');
        } else {
          const body = { ...payload };
          if (body.batchId) delete body.courseId;
          await client.call('/fees/recurring', { method: 'POST', body });
          done('Recurring fee created. Generate this month’s dues when you are ready.');
        }
      }}
    />
  );
}

export function RecurringFees({ client, context }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const [month, setMonth] = useState(todayInIndia().slice(0, 7));
  const resource = useResource(client, `/fees/recurring?page=${page}`, revision);
  const done = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const action = useAction(done);
  const generate = (recurringFeeId) =>
    action.run(async () => {
      const { data } = await client.call('/fees/recurring/generate', {
        method: 'POST',
        body: { month, ...(recurringFeeId ? { recurringFeeId } : {}) },
      });
      if (data.fees.length === 0) return `Nothing is due for ${monthLabel(`${month}-01`)}.`;
      const skipped = data.fees.reduce((sum, f) => sum + f.skipped, 0);
      return `${monthLabel(data.period)}: ${data.created} new invoice${data.created === 1 ? '' : 's'} across ${data.fees.length} fee${data.fees.length === 1 ? '' : 's'}${skipped ? `, ${skipped} already billed` : ''}.`;
    });
  return (
    <>
      <div className="toolbar">
        <label className="inline-month">
          Month
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        <button disabled={action.busy || !month} onClick={() => generate()}>
          Generate dues for the month
        </button>
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New recurring fee
        </button>
      </div>
      <p className="muted-note">
        Dues for the current month are also raised automatically each day by the scheduled fees run, and late fees are
        added once an invoice is overdue. Running it again never bills a student twice.
      </p>
      <ErrorLine error={action.error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="recurring fees">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'name', title: 'Fee', render: (v, r) => (r.categoryName ? `${v} · ${r.categoryName}` : v) },
                { key: 'target', title: 'Billed to', render: (_, r) => targetLabel(r) },
                { key: 'amountPaise', title: 'Amount', render: cell.paise },
                {
                  key: 'frequency',
                  title: 'Schedule',
                  render: (v, r) => `${humanize(v)}, due day ${r.dueDay}`,
                },
                {
                  key: 'startMonth',
                  title: 'Runs',
                  render: (v, r) => `${monthLabel(v)} → ${r.endMonth ? monthLabel(r.endMonth) : 'ongoing'}`,
                },
                { key: 'lastBilledPeriod', title: 'Last billed', render: monthLabel },
                { key: 'isActive', title: 'Status', render: (v) => <Badge value={v ? 'ACTIVE' : 'INACTIVE'} /> },
              ]}
              rows={rows}
              actions={(row) => (
                <>
                  <button onClick={() => setDialog({ kind: 'edit', fee: row })}>Edit</button>
                  {row.isActive && (
                    <button disabled={action.busy} onClick={() => generate(row.id)}>
                      Bill {monthLabel(`${month}-01`)}
                    </button>
                  )}
                  <button
                    disabled={action.busy}
                    onClick={() =>
                      action.run(
                        () =>
                          client.call(`/fees/recurring/${row.id}`, {
                            method: 'PATCH',
                            body: { isActive: !row.isActive, version: row.version },
                          }),
                        row.isActive ? `${row.name} paused.` : `${row.name} resumed.`,
                      )
                    }
                  >
                    {row.isActive ? 'Pause' : 'Resume'}
                  </button>
                </>
              )}
              empty="No recurring fees yet. Add monthly tuition, transport or similar charges here."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'new' && (
        <RecurringForm client={client} context={context} close={() => setDialog(null)} done={done} />
      )}
      {dialog?.kind === 'edit' && (
        <RecurringForm client={client} context={context} fee={dialog.fee} close={() => setDialog(null)} done={done} />
      )}
    </>
  );
}

// Categories -------------------------------------------------------------------------

export function Categories({ client }) {
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/fees/categories', revision);
  const done = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const action = useAction(done);
  const fields = [
    { name: 'name', label: 'Name', placeholder: 'Tuition, Transport, Exam…', max: 80 },
    { name: 'description', label: 'Description', type: 'textarea', optional: true, max: 300 },
  ];
  return (
    <>
      <div className="toolbar">
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New category
        </button>
      </div>
      <p className="muted-note">
        Categories group charges (tuition, transport, exam, hostel…) so collections and dues can be read per head. Pick
        one on fee structures, recurring fees and one-off invoices.
      </p>
      <ErrorLine error={action.error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="categories">
        {(rows) => (
          <Table
            columns={[
              { key: 'name', title: 'Category' },
              { key: 'description', title: 'Description', render: (v) => v || '—' },
              { key: 'isActive', title: 'Status', render: (v) => <Badge value={v ? 'ACTIVE' : 'INACTIVE'} /> },
            ]}
            rows={rows}
            actions={(row) => (
              <>
                <button onClick={() => setDialog({ kind: 'edit', row })}>Edit</button>
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(
                      () =>
                        client.call(`/fees/categories/${row.id}`, {
                          method: 'PATCH',
                          body: { isActive: !row.isActive, version: row.version },
                        }),
                      row.isActive ? `${row.name} deactivated.` : `${row.name} activated.`,
                    )
                  }
                >
                  {row.isActive ? 'Deactivate' : 'Activate'}
                </button>
              </>
            )}
            empty="No categories yet."
          />
        )}
      </Loaded>
      {dialog?.kind === 'new' && (
        <FormModal
          title="New fee category"
          fields={fields}
          submitLabel="Create category"
          close={() => setDialog(null)}
          onSubmit={async (payload) => {
            await client.call('/fees/categories', { method: 'POST', body: payload });
            done('Category created.');
          }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <FormModal
          title={`Edit ${dialog.row.name}`}
          fields={fields}
          initial={{ name: dialog.row.name, description: dialog.row.description ?? '' }}
          submitLabel="Save"
          close={() => setDialog(null)}
          onSubmit={async (payload, values) => {
            const body = { ...payload, version: dialog.row.version };
            if (!values.description) body.description = null;
            await client.call(`/fees/categories/${dialog.row.id}`, { method: 'PATCH', body });
            done('Category updated.');
          }}
        />
      )}
    </>
  );
}

/** Per-category table for the Summary tab. */
export function CategoryBreakdown({ rows }) {
  if (!rows?.length) return null;
  return (
    <section className="panel">
      <h2>By category</h2>
      <Table
        columns={[
          { key: 'categoryName', title: 'Category' },
          { key: 'billedPaise', title: 'Billed (due in range)', render: cell.paise },
          { key: 'collectedPaise', title: 'Collected (in range)', render: cell.paise },
          { key: 'outstandingPaise', title: 'Outstanding (all time)', render: cell.paise },
        ]}
        rows={rows.map((r) => ({ ...r, id: r.categoryId ?? 'none' }))}
      />
    </section>
  );
}
