import React, { useState } from 'react';

import { toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize, todayInIndia } from '../format.js';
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
  Tabs,
  useAction,
  useResource,
} from '../ui.jsx';

// Lead pipeline before an admission request: source, counsellor, follow-up log with the next follow-up
// date (the reminder), and conversion into a pending admission request.

const MOBILE = { type: 'tel', pattern: '[6-9][0-9]{9}', help: '10-digit Indian mobile number' };
const SOURCES = ['WALK_IN', 'PHONE', 'WEBSITE', 'REFERRAL', 'SOCIAL_MEDIA', 'ADVERTISEMENT', 'EVENT', 'OTHER'];
const CHANNELS = ['CALL', 'VISIT', 'WHATSAPP', 'SMS', 'EMAIL', 'OTHER'];
const NEXT_STATUSES = ['CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP', 'LOST'];
const OPEN = ['NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'FOLLOW_UP'];
const choice = (values) => values.map((v) => ({ value: v, label: humanize(v) }));

const VIEWS = {
  open: 'open=true&sortBy=nextFollowUpOn&sortOrder=asc',
  today: 'open=true&due=TODAY',
  overdue: 'open=true&due=OVERDUE&sortBy=nextFollowUpOn&sortOrder=asc',
  converted: 'status=CONVERTED',
  lost: 'status=LOST',
};

function detailFields(context, options, counsellors) {
  return [
    { name: 'studentName', label: 'Student name', max: 150 },
    { name: 'guardianName', label: 'Parent or guardian', optional: true, max: 150 },
    { name: 'phone', label: 'Mobile', ...MOBILE },
    { name: 'email', label: 'Email', type: 'email', optional: true, max: 254 },
    isSchool(context)
      ? {
          name: 'standardId',
          label: 'Interested in class',
          type: 'select',
          optional: true,
          options: toOptions(options?.standards),
        }
      : {
          name: 'courseId',
          label: 'Interested in course',
          type: 'select',
          optional: true,
          options: toOptions(options?.courses),
        },
    { name: 'source', label: 'Source', type: 'select', options: choice(SOURCES) },
    {
      name: 'counsellorMemberId',
      label: 'Counsellor',
      type: 'select',
      optional: true,
      options: (counsellors ?? []).map((c) => ({ value: c.memberId, label: `${c.fullName} (${c.roleName})` })),
    },
    { name: 'nextFollowUpOn', label: 'Next follow-up', type: 'date', optional: true, min: todayInIndia() },
    { name: 'notes', label: 'Notes', type: 'textarea', optional: true, max: 2000 },
  ];
}

function EnquiryForm({ client, context, options, counsellors, enquiry, close, done }) {
  const fields = detailFields(context, options, counsellors);
  const initial = enquiry
    ? Object.fromEntries(fields.map((f) => [f.name, enquiry[f.name] ?? '']))
    : { source: 'WALK_IN', nextFollowUpOn: todayInIndia() };
  return (
    <FormModal
      title={enquiry ? `Edit ${enquiry.studentName}` : 'New enquiry'}
      description={
        enquiry ? undefined : 'A lead from the front desk, a call or the website. One open enquiry per mobile number.'
      }
      fields={fields}
      initial={initial}
      submitLabel={enquiry ? 'Save changes' : 'Save enquiry'}
      close={close}
      onSubmit={async (payload) => {
        if (enquiry) {
          await client.call(`/enquiries/${enquiry.id}`, {
            method: 'PATCH',
            body: { ...payload, version: enquiry.version },
          });
          done('Enquiry updated.');
        } else {
          await client.call('/enquiries', { method: 'POST', body: payload });
          done('Enquiry saved.');
        }
      }}
    />
  );
}

function FollowUpForm({ client, enquiry, close, done }) {
  const fields = [
    { name: 'channel', label: 'How you reached them', type: 'select', options: choice(CHANNELS) },
    { name: 'note', label: 'What happened', type: 'textarea', max: 1000 },
    { name: 'status', label: 'Status now', type: 'select', options: choice(NEXT_STATUSES) },
    {
      name: 'nextFollowUpOn',
      label: 'Next follow-up',
      type: 'date',
      optional: true,
      min: todayInIndia(),
      visible: (v) => v.status && v.status !== 'LOST',
    },
    { name: 'lostReason', label: 'Why it was lost', max: 500, visible: (v) => v.status === 'LOST' },
  ];
  return (
    <FormModal
      title={`Follow-up: ${enquiry.studentName}`}
      fields={fields}
      initial={{
        channel: 'CALL',
        status: enquiry.status === 'NEW' || enquiry.status === 'LOST' ? 'CONTACTED' : enquiry.status,
      }}
      submitLabel="Log follow-up"
      close={close}
      onSubmit={async (payload) => {
        await client.call(`/enquiries/${enquiry.id}/follow-ups`, { method: 'POST', body: payload });
        done('Follow-up logged.');
      }}
    />
  );
}

function ConvertForm({ client, options, enquiry, close, done }) {
  const fields = [
    {
      name: 'gender',
      label: 'Gender',
      type: 'select',
      optional: true,
      options: choice(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED']),
    },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date', optional: true },
    { name: 'studentPhone', label: 'Student mobile', optional: true, ...MOBILE },
    { name: 'address', label: 'Address', type: 'textarea', optional: true, max: 500 },
    ...(enquiry.courseId
      ? [
          {
            name: 'batchId',
            label: 'Preferred batch',
            type: 'select',
            optional: true,
            options: toOptions(options?.batches.filter((b) => b.courseId === enquiry.courseId)),
          },
        ]
      : []),
    { name: 'note', label: 'Note for the history', type: 'textarea', optional: true, max: 1000 },
  ];
  return (
    <FormModal
      title={`Convert ${enquiry.studentName}`}
      description="Creates a pending admission request from this enquiry (the mobile becomes the guardian's). Approve it under Admissions to create the student."
      fields={fields}
      submitLabel="Create admission request"
      close={close}
      onSubmit={async (payload) => {
        await client.call(`/enquiries/${enquiry.id}/convert`, {
          method: 'POST',
          body: { ...payload, version: enquiry.version },
        });
        done('Converted. The admission request is waiting under Admissions.');
      }}
    />
  );
}

function EnquiryDetail({ client, context, options, counsellors, id, close, changedList }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const resource = useResource(client, `/enquiries/${id}`, revision);
  const changed = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
    changedList();
  };
  const action = useAction((message) => {
    changedList();
    close(message);
  });
  return (
    <Modal title="Enquiry" close={() => close()} wide>
      <Loaded resource={resource} what="the enquiry">
        {(e) => {
          const open = OPEN.includes(e.status);
          return (
            <div className="editor">
              <header className="detail-head">
                <div>
                  <h3>{e.studentName}</h3>
                  <p>
                    {e.interestedIn ?? 'Class or course not chosen'} · {humanize(e.source)}
                  </p>
                </div>
                <Badge value={e.status} />
              </header>
              {notice && (
                <p className="notice" role="status">
                  {notice}
                </p>
              )}
              <Facts
                items={[
                  ['Parent or guardian', e.guardianName ?? '—'],
                  ['Mobile', e.phone],
                  ['Email', e.email ?? '—'],
                  ['Counsellor', e.counsellorName ?? 'Not assigned'],
                  ['Next follow-up', e.nextFollowUpOn ? formatDate(e.nextFollowUpOn) : '—'],
                  ['Received', formatDate(e.createdAt)],
                  ...(e.lostReason ? [['Lost because', e.lostReason]] : []),
                ]}
              />
              {e.notes && <p className="answer">{e.notes}</p>}
              <ErrorLine error={action.error} />
              <div className="actions">
                {e.status !== 'CONVERTED' && <button onClick={() => setDialog('follow')}>Log follow-up</button>}
                {open && <button onClick={() => setDialog('edit')}>Edit</button>}
                {open && (
                  <button className="primary" onClick={() => setDialog('convert')}>
                    Convert to admission
                  </button>
                )}
                {e.status !== 'CONVERTED' && (
                  <button
                    className="danger"
                    disabled={action.busy}
                    onClick={() =>
                      window.confirm(`Remove the enquiry for ${e.studentName}?`) &&
                      action.run(
                        () => client.call(`/enquiries/${e.id}`, { method: 'DELETE', body: { version: e.version } }),
                        'Enquiry removed.',
                      )
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
              <h4>History</h4>
              {e.followUps.length ? (
                <ol className="timeline">
                  {e.followUps.map((f) => (
                    <li key={f.id}>
                      <strong>{humanize(f.channel)}</strong> · {formatDate(f.createdAt)} · {f.byName ?? 'Staff'} →{' '}
                      <Badge value={f.statusAfter} />
                      <p>{f.note}</p>
                      {f.nextFollowUpOn && <small>Next follow-up {formatDate(f.nextFollowUpOn)}</small>}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="empty">No follow-ups yet.</p>
              )}
              {dialog === 'follow' && (
                <FollowUpForm client={client} enquiry={e} close={() => setDialog(null)} done={changed} />
              )}
              {dialog === 'edit' && (
                <EnquiryForm
                  client={client}
                  context={context}
                  options={options}
                  counsellors={counsellors}
                  enquiry={e}
                  close={() => setDialog(null)}
                  done={changed}
                />
              )}
              {dialog === 'convert' && (
                <ConvertForm
                  client={client}
                  options={options}
                  enquiry={e}
                  close={() => setDialog(null)}
                  done={changed}
                />
              )}
            </div>
          );
        }}
      </Loaded>
    </Modal>
  );
}

export function EnquiriesPage({ client, context }) {
  const [view, setView] = useState('open');
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const options = useAcademicOptions(client, context);
  const counsellors = useResource(client, '/enquiries/counsellors')?.payload?.data;
  const query = `${VIEWS[view]}${mine ? '&mine=true' : ''}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`;
  const resource = useResource(client, `/enquiries?${query}&page=${page}&limit=20`, revision);
  const refresh = () => setRevision((r) => r + 1);
  const done = (message) => {
    setDialog(null);
    if (message) setNotice(message);
    refresh();
  };
  const today = todayInIndia();
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Enquiries</h1>
          <p>Leads before admission: follow-ups, reminders and conversion into an admission request.</p>
        </div>
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New enquiry
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Tabs
        tabs={[
          ['open', 'Open'],
          ['today', 'Due today'],
          ['overdue', 'Overdue'],
          ['converted', 'Converted'],
          ['lost', 'Lost'],
        ]}
        active={view}
        onChange={(next) => {
          setView(next);
          setPage(1);
        }}
      />
      <div className="filters">
        <input
          type="search"
          placeholder="Search name or mobile"
          aria-label="Search enquiries"
          maxLength={100}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
        <label className="checkbox">
          <input
            type="checkbox"
            checked={mine}
            onChange={(event) => {
              setMine(event.target.checked);
              setPage(1);
            }}
          />{' '}
          Only mine
        </label>
      </div>
      <Loaded resource={resource} what="enquiries">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'studentName', title: 'Student' },
                { key: 'interestedIn', title: 'Interested in', render: (v) => v ?? '—' },
                { key: 'phone', title: 'Mobile' },
                { key: 'source', title: 'Source', render: humanize },
                { key: 'counsellorName', title: 'Counsellor', render: (v) => v ?? '—' },
                {
                  key: 'nextFollowUpOn',
                  title: 'Next follow-up',
                  render: (v) =>
                    v ? (
                      <span className={v < today ? 'overdue' : undefined}>
                        {formatDate(v)}
                        {v < today ? ' (overdue)' : v === today ? ' (today)' : ''}
                      </span>
                    ) : (
                      '—'
                    ),
                },
                { key: 'status', title: 'Status', render: (v) => <Badge value={v} /> },
              ]}
              rows={rows}
              actions={(row) => <button onClick={() => setDialog({ kind: 'detail', id: row.id })}>Open</button>}
              empty={view === 'today' ? 'No follow-ups due today.' : 'No enquiries here.'}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'new' && (
        <EnquiryForm
          client={client}
          context={context}
          options={options}
          counsellors={counsellors}
          close={() => setDialog(null)}
          done={done}
        />
      )}
      {dialog?.kind === 'detail' && (
        <EnquiryDetail
          client={client}
          context={context}
          options={options}
          counsellors={counsellors}
          id={dialog.id}
          close={done}
          changedList={refresh}
        />
      )}
    </>
  );
}
