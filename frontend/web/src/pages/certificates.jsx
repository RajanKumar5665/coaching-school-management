import React, { useState } from 'react';

import { formatDate, formatPaise, humanize } from '../format.js';
import { P, can } from '../permissions.js';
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
  useAction,
  useResource,
} from '../ui.jsx';
import { StudentSearch } from './fees.jsx';
import { formatDateTime } from './online-tests.jsx';
import { saveBlob } from './student-files.jsx';

/**
 * Certificates (Phase 8): transfer, bonafide, character and course completion certificates go from a
 * draft, through approval, to an issued, numbered PDF. Anyone with documents:issue drafts and sends for
 * approval; documents:approve also issues, rejects and cancels. The server decides; buttons follow the
 * `actions` it returns for each document.
 */

const PROMOTION = [
  { value: 'QUALIFIED', label: 'Yes, qualified' },
  { value: 'NOT_QUALIFIED', label: 'Not qualified' },
  { value: 'NOT_APPLICABLE', label: 'Not applicable' },
];

/** Detail fields of each certificate type (match the server's checks). */
const DETAIL_FIELDS = {
  TRANSFER_CERTIFICATE: [
    { name: 'dateOfLeaving', label: 'Date of leaving', type: 'date' },
    { name: 'reasonForLeaving', label: 'Reason for leaving', max: 200 },
    {
      name: 'lastClassStudied',
      label: 'Class last studied',
      optional: true,
      max: 100,
      help: 'Leave empty to print the current class.',
    },
    {
      name: 'lastExamResult',
      label: 'Last examination taken, with result',
      optional: true,
      max: 150,
      placeholder: 'e.g. Class 6 annual exam, passed',
    },
    { name: 'promotionStatus', label: 'Qualified for promotion', type: 'select', options: PROMOTION },
    { name: 'conduct', label: 'General conduct', optional: true, max: 60, placeholder: 'Good' },
    { name: 'nationality', label: 'Nationality', optional: true, max: 40, placeholder: 'Indian' },
    { name: 'workingDays', label: 'Total working days', type: 'number', optional: true, min: 0, max: 400 },
    { name: 'daysPresent', label: 'Days present', type: 'number', optional: true, min: 0, max: 400 },
    {
      name: 'duesNote',
      label: 'Note on unpaid fees',
      optional: true,
      max: 200,
      help: 'Needed only if fees are still due; printed on the certificate.',
    },
    { name: 'remarks', label: 'Remarks', type: 'textarea', optional: true, max: 300 },
  ],
  BONAFIDE_CERTIFICATE: [
    { name: 'purpose', label: 'Purpose', max: 150, placeholder: 'e.g. opening a bank account' },
    { name: 'remarks', label: 'Remarks', type: 'textarea', optional: true, max: 300 },
  ],
  CHARACTER_CERTIFICATE: [
    { name: 'conduct', label: 'Conduct', optional: true, max: 60, placeholder: 'Good' },
    { name: 'studiedUpTo', label: 'Studied here up to', type: 'date', optional: true },
    { name: 'remarks', label: 'Remarks', type: 'textarea', optional: true, max: 300 },
  ],
  COURSE_COMPLETION_CERTIFICATE: [
    {
      name: 'courseName',
      label: 'Course',
      optional: true,
      max: 120,
      help: "Leave empty to print the student's course.",
    },
    { name: 'completedOn', label: 'Completed on', type: 'date' },
    { name: 'performance', label: 'Performance / grade', optional: true, max: 100 },
    { name: 'remarks', label: 'Remarks', type: 'textarea', optional: true, max: 300 },
  ],
};

const STATUS_TABS = [
  ['PENDING_APPROVAL', 'Waiting for approval'],
  ['DRAFT', 'Drafts'],
  ['REJECTED', 'Rejected'],
  ['ISSUED', 'Issued'],
  ['CANCELLED', 'Cancelled'],
  ['', 'All'],
];

const asFormValues = (details = {}) =>
  Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v == null ? '' : String(v)]));

async function downloadPdf(client, doc) {
  const blob = await client.call(`/documents/${doc.id}/pdf`, { binary: true });
  saveBlob(blob, `${doc.documentNumber ?? `draft-${doc.studentCode}`}.pdf`.replace(/[^A-Za-z0-9.-]+/g, '-'));
}

function NewCertificate({ client, types, close, done }) {
  const [student, setStudent] = useState(null);
  const [type, setType] = useState(types[0]?.code ?? '');
  const fields = [
    ...(DETAIL_FIELDS[type] ?? []),
    {
      name: 'submit',
      label: 'Send for approval now',
      type: 'checkbox',
      optional: true,
    },
  ];
  return (
    <FormModal
      key={type}
      title="New certificate"
      submitLabel="Create"
      fields={fields}
      initial={{ submit: true }}
      close={close}
      onSubmit={async ({ submit, ...details }) => {
        if (!student) throw new Error('Choose the student.');
        const { data } = await client.call('/documents', {
          method: 'POST',
          body: { documentType: type, studentId: student.id, details, submit: Boolean(submit) },
        });
        done(data, submit ? 'Certificate sent for approval.' : 'Draft saved.');
      }}
      lead={() => (
        <>
          <label>
            Certificate
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {types.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <StudentSearch client={client} value={student} onChange={setStudent} status="" />
        </>
      )}
    />
  );
}

function EditDetails({ client, doc, close, done }) {
  return (
    <FormModal
      title={`Edit ${doc.name.toLowerCase()}`}
      fields={DETAIL_FIELDS[doc.documentType]}
      initial={asFormValues(doc.details)}
      close={close}
      onSubmit={async (details) => {
        const { data } = await client.call(`/documents/${doc.id}`, {
          method: 'PUT',
          body: { version: doc.version, details },
        });
        done(data, doc.status === 'REJECTED' ? 'Updated; it is a draft again.' : 'Draft updated.');
      }}
    />
  );
}

/** A note or reason, then the workflow step. */
function StepWithNote({ client, doc, step, close, done }) {
  const config = {
    approve: {
      title: `Approve and issue ${doc.name.toLowerCase()}`,
      label: 'Approve and issue',
      field: { name: 'note', label: 'Note for the history', optional: true, type: 'textarea', max: 500 },
      description: 'Issuing gives the next number and freezes what is printed. It cannot be edited afterwards.',
      message: 'Issued.',
    },
    reject: {
      title: 'Reject',
      label: 'Reject',
      field: { name: 'note', label: 'What needs to change', type: 'textarea', max: 500 },
      message: 'Rejected; the requester can edit it and send it again.',
    },
    cancel: {
      title: `Cancel ${doc.documentNumber ?? doc.name.toLowerCase()}`,
      label: 'Cancel document',
      field: { name: 'reason', label: 'Reason', type: 'textarea', max: 500 },
      description:
        doc.status === 'ISSUED'
          ? 'The number is not reused, and the public check will show it as cancelled. Cancelling a transfer certificate does not change the student back to active.'
          : 'The request is closed and kept in the history.',
      message: 'Cancelled.',
    },
  }[step];
  return (
    <FormModal
      title={config.title}
      submitLabel={config.label}
      description={config.description}
      fields={[config.field]}
      close={close}
      onSubmit={async (body) => {
        const { data } = await client.call(`/documents/${doc.id}/${step}`, {
          method: 'POST',
          body: { version: doc.version, ...body },
        });
        done(data, config.message);
      }}
    />
  );
}

const DETAIL_LABELS = Object.fromEntries(
  Object.values(DETAIL_FIELDS)
    .flat()
    .map((f) => [f.name, f.label]),
);
const detailValue = (key, value) =>
  value === '' || value == null
    ? null
    : /^\d{4}-\d{2}-\d{2}$/.test(String(value))
      ? formatDate(value)
      : key === 'promotionStatus'
        ? PROMOTION.find((p) => p.value === value)?.label
        : String(value);

function CertificateDetail({ client, id, close, changed }) {
  const [revision, setRevision] = useState(0);
  const [step, setStep] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, `/documents/${id}`, revision);
  const action = useAction((message) => {
    setNotice(message);
    setRevision((r) => r + 1);
    changed();
  });
  const after = (message) => {
    setStep(null);
    setNotice(message);
    setRevision((r) => r + 1);
    changed();
  };
  return (
    <Modal title="Certificate" close={close} wide locked={action.busy}>
      <Loaded resource={resource} what="certificate">
        {(doc) => (
          <div className="detail">
            <div className="detail-head">
              <h3>
                {doc.name} · {doc.studentName}
              </h3>
              <Badge value={doc.status} />
            </div>
            {notice && <p className="notice">{notice}</p>}
            <Facts
              items={[
                ['Number', doc.documentNumber ?? 'Given on issue'],
                ['Student', `${doc.studentName} · ${doc.studentCode} (${humanize(doc.studentStatus)})`],
                ['Requested by', `${doc.requestedByName ?? '—'} · ${formatDateTime(doc.createdAt)}`],
                [
                  doc.status === 'REJECTED' ? 'Rejected by' : 'Approved by',
                  doc.decidedAt ? `${doc.decidedByName ?? '—'} · ${formatDateTime(doc.decidedAt)}` : null,
                ],
                ['Note', doc.decisionNote],
                ['Issued', doc.issuedAt ? formatDateTime(doc.issuedAt) : null],
                ['Verification code', doc.verificationCode],
                [
                  'Fees at issue',
                  doc.snapshot?.dues
                    ? doc.snapshot.dues.cleared
                      ? 'All paid'
                      : `${formatPaise(doc.snapshot.dues.outstandingPaise)} due`
                    : null,
                ],
                [
                  'Cancelled',
                  doc.cancelledAt
                    ? `${doc.cancelledByName ?? '—'} · ${formatDateTime(doc.cancelledAt)} · ${doc.cancelReason}`
                    : null,
                ],
              ].filter(([, v]) => v != null)}
            />
            <h4>Details</h4>
            <Facts
              items={Object.entries(doc.details)
                .map(([k, v]) => [DETAIL_LABELS[k] ?? humanize(k), detailValue(k, v)])
                .filter(([, v]) => v != null)}
            />
            <div className="actions">
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await downloadPdf(client, doc);
                    return doc.documentNumber ? 'PDF downloaded.' : 'Draft preview downloaded.';
                  })
                }
              >
                {doc.documentNumber ? 'Download PDF' : 'Preview PDF'}
              </button>
              {doc.actions.edit && <button onClick={() => setStep('edit')}>Edit</button>}
              {doc.actions.submit && (
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(
                      () =>
                        client.call(`/documents/${doc.id}/submit`, { method: 'POST', body: { version: doc.version } }),
                      'Sent for approval.',
                    )
                  }
                >
                  Send for approval
                </button>
              )}
              {doc.actions.recall && (
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(
                      () =>
                        client.call(`/documents/${doc.id}/recall`, { method: 'POST', body: { version: doc.version } }),
                      'Recalled to draft.',
                    )
                  }
                >
                  Recall
                </button>
              )}
              {doc.actions.approve && (
                <button className="primary" onClick={() => setStep('approve')}>
                  Approve and issue
                </button>
              )}
              {doc.actions.reject && <button onClick={() => setStep('reject')}>Reject</button>}
              {doc.actions.cancel && (
                <button className="danger" onClick={() => setStep('cancel')}>
                  Cancel
                </button>
              )}
            </div>
            <ErrorLine error={action.error} />
            <h4>History</h4>
            <ol className="history">
              {doc.history.map((e) => (
                <li key={e.id}>
                  <strong>{humanize(e.action)}</strong> · {e.actorName ?? 'Someone'} · {formatDateTime(e.createdAt)}
                  {e.note && <span className="help"> — {e.note}</span>}
                </li>
              ))}
            </ol>
            {step === 'edit' && (
              <EditDetails client={client} doc={doc} close={() => setStep(null)} done={(_, m) => after(m)} />
            )}
            {['approve', 'reject', 'cancel'].includes(step) && (
              <StepWithNote
                client={client}
                doc={doc}
                step={step}
                close={() => setStep(null)}
                done={(_, m) => after(m)}
              />
            )}
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

export function CertificatesPage({ client, context }) {
  const approver = can(context, P.DOCUMENTS_APPROVE);
  const [status, setStatus] = useState(approver ? 'PENDING_APPROVAL' : '');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState(null);
  const [notice, setNotice] = useState('');
  const types = useResource(client, '/documents/types');
  const counts = useResource(client, '/documents/counts', revision);
  const query = new URLSearchParams({ page, limit: 20, sortBy: 'createdAt', sortOrder: 'desc' });
  if (status) query.set('status', status);
  if (search.trim()) query.set('search', search.trim());
  const resource = useResource(client, `/documents?${query}`, revision);
  const count = (key) => counts?.payload?.data?.[key] ?? 0;
  const refresh = () => setRevision((r) => r + 1);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Certificates</h1>
          <p>
            Draft a certificate, send it for approval, and download the numbered PDF once it is issued. Numbers,
            templates and signatures come from Documents and signatures.
          </p>
        </div>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Tabs
        tabs={STATUS_TABS.map(([key, title]) => [
          key,
          key && ['PENDING_APPROVAL', 'DRAFT', 'REJECTED'].includes(key) && count(key)
            ? `${title} (${count(key)})`
            : title,
        ])}
        active={status}
        onChange={(key) => {
          setStatus(key);
          setPage(1);
        }}
      />
      <section className="panel">
        <div className="toolbar">
          <input
            type="search"
            aria-label="Search certificates"
            placeholder="Search by student, code or number"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <button className="primary" disabled={!types?.payload} onClick={() => setCreating(true)}>
            New certificate
          </button>
        </div>
        <Loaded resource={resource} what="certificates">
          {(rows, meta) => (
            <>
              <Table
                rows={rows}
                empty={status === 'PENDING_APPROVAL' ? 'Nothing is waiting for approval.' : 'No certificates here.'}
                columns={[
                  { key: 'name', title: 'Certificate' },
                  { key: 'studentName', title: 'Student', render: (v, r) => `${v} · ${r.studentCode}` },
                  { key: 'documentNumber', title: 'Number' },
                  { key: 'status', title: 'Status', render: (v) => <Badge value={v} /> },
                  { key: 'requestedByName', title: 'Requested by' },
                  { key: 'createdAt', title: 'Created', render: (v) => formatDate(v) },
                ]}
                actions={(row) => <button onClick={() => setOpen(row.id)}>Open</button>}
              />
              <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
            </>
          )}
        </Loaded>
      </section>
      {creating && types?.payload && (
        <NewCertificate
          client={client}
          types={types.payload.data}
          close={() => setCreating(false)}
          done={(doc, message) => {
            setCreating(false);
            setNotice(message);
            refresh();
            setOpen(doc.id);
          }}
        />
      )}
      {open && <CertificateDetail client={client} id={open} close={() => setOpen(null)} changed={refresh} />}
    </>
  );
}
