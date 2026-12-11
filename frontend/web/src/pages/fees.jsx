import React, { useEffect, useState } from 'react';

import { toOptions, useAcademicOptions } from '../academic-options.js';
import { formatPaise, humanize, rupeesToPaise, todayInIndia } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import {
  Badge,
  ErrorLine,
  Facts,
  FormModal,
  Loaded,
  Modal,
  Pager,
  Table,
  Tabs,
  cell,
  useAction,
  useResource,
} from '../ui.jsx';
import { FeeDocument, PrintButton } from '../fee-document.jsx';
import { Categories, CategoryBreakdown, Dues, RecurringFees, Statement, useCategoryOptions } from './fees-finance.jsx';

const METHODS = ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD'].map((m) => ({ value: m, label: humanize(m) }));
const balanceOf = (i) => Number(i.grossPaise) - Number(i.discountPaise) + Number(i.lateFeePaise) - Number(i.paidPaise);

/** Search-as-you-type student chooser used inside forms. */
export function StudentSearch({ client, value, onChange, status = 'ACTIVE' }) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState([]);
  useEffect(() => {
    if (term.trim().length < 2) {
      setResults([]);
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client
        .call(`/students?${status ? `status=${status}&` : ''}limit=10&search=${encodeURIComponent(term.trim())}`, {
          signal: controller.signal,
        })
        .then(({ data }) => setResults(data))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, term, status]);
  return (
    <label>
      Student
      {value ? (
        <span className="chosen">
          {value.fullName} · {value.studentCode}{' '}
          <button type="button" className="link" onClick={() => onChange(null)}>
            change
          </button>
        </span>
      ) : (
        <>
          <input
            type="search"
            placeholder="Type a name or student code"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          {results.length > 0 && (
            <ul className="suggestions">
              {results.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => onChange(s)}>
                    {s.fullName} · {s.studentCode}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </label>
  );
}

function InstallmentEditor({ rows, setRows }) {
  const update = (index, key, value) => setRows(rows.map((r, i) => (i === index ? { ...r, [key]: value } : r)));
  const total = rows.reduce((sum, r) => sum + (rupeesToPaise(r.amount) ?? 0), 0);
  return (
    <fieldset className="installments">
      <legend>Installments</legend>
      {rows.map((row, index) => (
        <div key={index} className="installment">
          <input
            aria-label={`Installment ${index + 1} label`}
            placeholder="Term 1"
            maxLength={60}
            value={row.label}
            onChange={(e) => update(index, 'label', e.target.value)}
            required
          />
          <input
            aria-label={`Installment ${index + 1} due date`}
            type="date"
            value={row.dueDate}
            onChange={(e) => update(index, 'dueDate', e.target.value)}
            required
          />
          <input
            aria-label={`Installment ${index + 1} amount in rupees`}
            inputMode="decimal"
            placeholder="₹ 0.00"
            pattern="\d{1,9}(\.\d{1,2})?"
            value={row.amount}
            onChange={(e) => update(index, 'amount', e.target.value)}
            required
          />
          <button
            type="button"
            aria-label="Remove installment"
            disabled={rows.length === 1}
            onClick={() => setRows(rows.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <div className="installment-foot">
        <button
          type="button"
          disabled={rows.length >= 24}
          onClick={() => setRows([...rows, { label: '', dueDate: '', amount: '' }])}
        >
          Add installment
        </button>
        <span>Total {formatPaise(total)}</span>
      </div>
    </fieldset>
  );
}

function NewStructure({ client, context, close, done }) {
  const options = useAcademicOptions(client, context);
  const categories = useCategoryOptions(client);
  const [rows, setRows] = useState([{ label: 'Term 1', dueDate: '', amount: '' }]);
  const school = isSchool(context);
  return (
    <FormModal
      title="New fee structure"
      description="A structure is a schedule of installments. Generating invoices applies it to every matching active student."
      fields={[
        { name: 'name', label: 'Name', placeholder: 'Class 5 tuition 2026-27', max: 120 },
        { name: 'categoryId', label: 'Category', type: 'select', optional: true, options: categories },
        {
          name: 'academicSessionId',
          label: 'Session',
          type: 'select',
          optional: true,
          options: toOptions(options?.sessions),
        },
        school
          ? {
              name: 'standardId',
              label: 'Class',
              type: 'select',
              optional: true,
              options: toOptions(options?.standards),
              placeholder: 'All classes',
            }
          : {
              name: 'courseId',
              label: 'Course',
              type: 'select',
              optional: true,
              options: toOptions(options?.courses),
              placeholder: 'All courses',
            },
        { name: 'lateFeePaise', label: 'Late fee per overdue invoice (₹)', type: 'rupees', optional: true },
      ]}
      submitLabel="Create structure"
      close={close}
      onSubmit={async (payload) => {
        const installments = rows.map((r, i) => {
          const amountPaise = rupeesToPaise(r.amount);
          if (!amountPaise) throw new Error(`Installment ${i + 1}: enter an amount like 1500 or 1500.50.`);
          return { label: r.label.trim(), dueDate: r.dueDate, amountPaise };
        });
        await client.call('/fees/structures', { method: 'POST', body: { ...payload, installments } });
        done('Fee structure created.');
      }}
    >
      {() => <InstallmentEditor rows={rows} setRows={setRows} />}
    </FormModal>
  );
}

function StructureDetail({ client, structureId, close, changed }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, `/fees/structures/${structureId}`, revision);
  const action = useAction((message) => {
    setNotice(message);
    setRevision((r) => r + 1);
    changed();
  });
  return (
    <Modal title="Fee structure" close={close} wide>
      <Loaded resource={resource} what="structure">
        {(s) => (
          <div className="detail">
            <h3>
              {s.name} <Badge value={s.isActive ? 'ACTIVE' : 'INACTIVE'} />
            </h3>
            <Facts
              items={[
                ['Total per student', formatPaise(s.totalPaise)],
                ['Late fee', formatPaise(s.lateFeePaise)],
              ]}
            />
            <Table
              columns={[
                { key: 'sequence', title: '#' },
                { key: 'label', title: 'Installment' },
                { key: 'dueDate', title: 'Due', render: cell.date },
                { key: 'amountPaise', title: 'Amount', render: cell.paise },
              ]}
              rows={s.installments}
            />
            {notice && (
              <p className="notice" role="status">
                {notice}
              </p>
            )}
            <ErrorLine error={action.error} />
            <div className="actions">
              <button
                className="primary"
                disabled={action.busy || !s.isActive}
                onClick={() =>
                  action.run(async () => {
                    const { data } = await client.call(`/fees/structures/${s.id}/invoices`, {
                      method: 'POST',
                      body: {},
                    });
                    return `Invoices generated for ${data.students} student${data.students === 1 ? '' : 's'}: ${data.created} new, ${data.skipped} already existed.`;
                  })
                }
              >
                Generate invoices
              </button>
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(
                    () =>
                      client.call(`/fees/structures/${s.id}`, {
                        method: 'PATCH',
                        body: { isActive: !s.isActive, version: s.version },
                      }),
                    s.isActive ? 'Structure deactivated.' : 'Structure activated.',
                  )
                }
              >
                {s.isActive ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

function Structures({ client, context }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const resource = useResource(client, `/fees/structures?page=${page}`, revision);
  return (
    <>
      <div className="toolbar">
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New structure
        </button>
      </div>
      <Loaded resource={resource} what="fee structures">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'name', title: 'Name' },
                { key: 'totalPaise', title: 'Total', render: cell.paise },
                { key: 'lateFeePaise', title: 'Late fee', render: cell.paise },
                { key: 'isActive', title: 'Status', render: (v) => <Badge value={v ? 'ACTIVE' : 'INACTIVE'} /> },
              ]}
              rows={rows}
              actions={(row) => <button onClick={() => setDialog({ kind: 'detail', id: row.id })}>Open</button>}
              empty="No fee structures yet."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'new' && (
        <NewStructure
          client={client}
          context={context}
          close={() => setDialog(null)}
          done={() => {
            setDialog(null);
            setRevision((r) => r + 1);
          }}
        />
      )}
      {dialog?.kind === 'detail' && (
        <StructureDetail
          client={client}
          structureId={dialog.id}
          close={() => setDialog(null)}
          changed={() => setRevision((r) => r + 1)}
        />
      )}
    </>
  );
}

function Invoices({ client, context, openReceipt }) {
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [statementFor, setStatementFor] = useState(null);
  const categories = useCategoryOptions(client, 0, true);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const query = new URLSearchParams({ page, limit: 20 });
  if (status) query.set('status', status);
  if (category) query.set('categoryId', category);
  const resource = useResource(client, `/fees/invoices?${query}`, revision);
  const done = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const lateFees = useAction(done);
  return (
    <>
      <div className="toolbar">
        <select
          aria-label="Invoice status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All invoices</option>
          {['UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED'].map((s) => (
            <option key={s} value={s}>
              {humanize(s)}
            </option>
          ))}
        </select>
        {categories.length > 0 && (
          <select
            aria-label="Fee category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        )}
        <button
          disabled={lateFees.busy}
          onClick={() =>
            lateFees.run(async () => {
              const { data } = await client.call('/fees/invoices/late-fees', { method: 'POST' });
              return `Late fee added to ${data.updated} overdue invoices.`;
            })
          }
        >
          Apply late fees
        </button>
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New invoice
        </button>
      </div>
      <ErrorLine error={lateFees.error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="invoices">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'invoiceNumber', title: 'Invoice' },
                { key: 'studentName', title: 'Student', render: (v, r) => `${v} · ${r.studentCode}` },
                {
                  key: 'description',
                  title: 'For',
                  render: (v, r) => (r.categoryName ? `${v} · ${r.categoryName}` : v),
                },
                { key: 'dueDate', title: 'Due', render: cell.date },
                { key: 'grossPaise', title: 'Amount', render: cell.paise },
                {
                  key: 'balance',
                  title: 'Balance',
                  render: (_, r) => (r.status === 'CANCELLED' ? '—' : formatPaise(balanceOf(r))),
                },
                { key: 'status', title: 'Status', render: cell.status },
              ]}
              rows={rows}
              actions={(row) => (
                <>
                  <button onClick={() => setDialog({ kind: 'view', row })}>View</button>
                  {['UNPAID', 'PARTIALLY_PAID'].includes(row.status) && (
                    <button onClick={() => setDialog({ kind: 'pay', row })}>Record payment</button>
                  )}
                  <button onClick={() => setStatementFor(row.studentId)}>Statement</button>
                  {row.status === 'UNPAID' && (
                    <button className="danger" onClick={() => setDialog({ kind: 'cancel', row })}>
                      Cancel
                    </button>
                  )}
                </>
              )}
              empty="No invoices."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'new' && <NewInvoice client={client} close={() => setDialog(null)} done={done} />}
      {dialog?.kind === 'view' && (
        <InvoiceView client={client} invoiceId={dialog.row.id} close={() => setDialog(null)} />
      )}
      {statementFor && (
        <Statement client={client} context={context} studentId={statementFor} close={() => setStatementFor(null)} />
      )}
      {dialog?.kind === 'pay' && (
        <FormModal
          title={`Payment for ${dialog.row.invoiceNumber}`}
          description={`${dialog.row.studentName}: balance ${formatPaise(balanceOf(dialog.row))}.`}
          fields={[
            { name: 'amountPaise', label: 'Amount received (₹)', type: 'rupees' },
            { name: 'method', label: 'Method', type: 'select', options: METHODS },
            { name: 'reference', label: 'Reference', optional: true, max: 120, help: 'UPI ID, cheque number, etc.' },
          ]}
          initial={{ amountPaise: (balanceOf(dialog.row) / 100).toFixed(2), method: 'CASH' }}
          submitLabel="Record payment"
          close={() => setDialog(null)}
          onSubmit={async (payload) => {
            const { data } = await client.call(`/fees/invoices/${dialog.row.id}/payments`, {
              method: 'POST',
              body: payload,
            });
            done(`Payment recorded. Receipt ${data.receipt.receiptNumber}.`);
            openReceipt(data.receipt.id);
          }}
        />
      )}
      {dialog?.kind === 'cancel' && (
        <FormModal
          title={`Cancel ${dialog.row.invoiceNumber}`}
          fields={[{ name: 'reason', label: 'Reason', type: 'textarea', max: 300 }]}
          submitLabel="Cancel invoice"
          close={() => setDialog(null)}
          onSubmit={async (payload) => {
            await client.call(`/fees/invoices/${dialog.row.id}/cancel`, {
              method: 'POST',
              body: { ...payload, version: dialog.row.version },
            });
            done('Invoice cancelled.');
          }}
        />
      )}
    </>
  );
}

function NewInvoice({ client, close, done }) {
  const [student, setStudent] = useState(null);
  const categories = useCategoryOptions(client);
  return (
    <FormModal
      title="New invoice"
      description="A one-off charge, such as a book or trip fee."
      fields={[
        { name: 'description', label: 'Description', max: 200 },
        { name: 'dueDate', label: 'Due date', type: 'date' },
        { name: 'grossPaise', label: 'Amount (₹)', type: 'rupees' },
        { name: 'categoryId', label: 'Category', type: 'select', optional: true, options: categories },
      ]}
      initial={{ dueDate: todayInIndia() }}
      submitLabel="Create invoice"
      close={close}
      onSubmit={async (payload) => {
        if (!student) throw new Error('Choose the student.');
        const { data } = await client.call('/fees/invoices', {
          method: 'POST',
          body: { ...payload, studentId: student.id },
        });
        done(`Invoice ${data.invoiceNumber} created.`);
      }}
    >
      {() => <StudentSearch client={client} value={student} onChange={setStudent} />}
    </FormModal>
  );
}

function Payments({ client, openReceipt }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [refunding, setRefunding] = useState(null);
  const resource = useResource(client, `/fees/payments?page=${page}`, revision);
  return (
    <>
      <Loaded resource={resource} what="payments">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'receiptNumber', title: 'Receipt' },
                { key: 'studentName', title: 'Student' },
                { key: 'invoiceNumber', title: 'Invoice' },
                { key: 'amountPaise', title: 'Amount', render: cell.paise },
                { key: 'refundedPaise', title: 'Refunded', render: (v) => (Number(v) ? formatPaise(v) : '—') },
                { key: 'method', title: 'Method', render: humanize },
                { key: 'paidAt', title: 'Paid', render: cell.date },
              ]}
              rows={rows}
              actions={(row) => (
                <>
                  {row.receiptId && <button onClick={() => openReceipt(row.receiptId)}>Receipt</button>}
                  {Number(row.refundedPaise) < Number(row.amountPaise) && (
                    <button onClick={() => setRefunding(row)}>Refund</button>
                  )}
                </>
              )}
              empty="No payments yet."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {refunding && (
        <FormModal
          title={`Refund ${refunding.receiptNumber}`}
          description={`Refundable: ${formatPaise(Number(refunding.amountPaise) - Number(refunding.refundedPaise))}. The invoice balance goes back up.`}
          fields={[
            { name: 'amountPaise', label: 'Refund amount (₹)', type: 'rupees' },
            { name: 'reason', label: 'Reason', type: 'textarea', max: 300 },
          ]}
          submitLabel="Refund"
          close={() => setRefunding(null)}
          onSubmit={async (payload) => {
            await client.call(`/fees/payments/${refunding.id}/refunds`, { method: 'POST', body: payload });
            setRefunding(null);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

function InvoiceView({ client, invoiceId, close }) {
  const resource = useResource(client, `/fees/invoices/${invoiceId}`);
  return (
    <Modal title="Invoice" close={close} wide>
      <Loaded resource={resource} what="invoice">
        {(invoice) => (
          <>
            <FeeDocument invoice={invoice} />
            <div className="doc-actions no-print">
              <PrintButton />
            </div>
          </>
        )}
      </Loaded>
    </Modal>
  );
}

function Receipt({ client, receiptId, close }) {
  const resource = useResource(client, `/fees/receipts/${receiptId}`);
  return (
    <Modal title="Receipt" close={close} wide>
      <Loaded resource={resource} what="receipt">
        {(r) => (
          <>
            <FeeDocument receipt={r} />
            <div className="doc-actions no-print">
              <PrintButton />
            </div>
          </>
        )}
      </Loaded>
    </Modal>
  );
}

function Summary({ client }) {
  const today = todayInIndia();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const resource = useResource(client, from && to ? `/fees/summary?from=${from}&to=${to}` : null);
  return (
    <>
      <div className="filters">
        <label>
          From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <Loaded resource={resource} what="summary">
        {(s) => (
          <>
            <section className="stats">
              <div className="stat">
                <span>Collected</span>
                <strong>{formatPaise(s.collectedPaise)}</strong>
              </div>
              <div className="stat">
                <span>Refunded</span>
                <strong>{formatPaise(s.refundedPaise)}</strong>
              </div>
              <div className="stat">
                <span>Outstanding (all time)</span>
                <strong>{formatPaise(s.outstandingPaise)}</strong>
              </div>
              <div className="stat">
                <span>Overdue</span>
                <strong>{formatPaise(s.overduePaise)}</strong>
                <small>{s.overdueInvoices} invoices</small>
              </div>
            </section>
            <CategoryBreakdown rows={s.byCategory} />
          </>
        )}
      </Loaded>
    </>
  );
}

export function FeesPage({ client, context }) {
  const [tab, setTab] = useState('invoices');
  const [receiptId, setReceiptId] = useState(null);
  const tabs = [
    ['invoices', 'Invoices'],
    ['dues', 'Dues & statements'],
    ['payments', 'Payments'],
    ['recurring', 'Recurring fees'],
    ['structures', 'Fee structures'],
    ['categories', 'Categories'],
    ...(can(context, P.VIEW_FINANCIAL_REPORTS) ? [['summary', 'Summary']] : []),
  ];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Fees</h1>
          <p>Dues, recurring charges, collections, receipts and statements. Amounts are in rupees.</p>
        </div>
      </header>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'invoices' && <Invoices client={client} context={context} openReceipt={setReceiptId} />}
      {tab === 'dues' && (
        <Dues
          client={client}
          context={context}
          studentPicker={(value, onChange) => <StudentSearch client={client} value={value} onChange={onChange} />}
        />
      )}
      {tab === 'payments' && <Payments client={client} openReceipt={setReceiptId} />}
      {tab === 'recurring' && <RecurringFees client={client} context={context} />}
      {tab === 'structures' && <Structures client={client} context={context} />}
      {tab === 'categories' && <Categories client={client} />}
      {tab === 'summary' && <Summary client={client} />}
      {receiptId && <Receipt client={client} receiptId={receiptId} close={() => setReceiptId(null)} />}
    </>
  );
}
