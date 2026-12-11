import React, { useState } from 'react';

import { groupOptions, groupQuery, toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize } from '../format.js';
import { isSchool } from '../permissions.js';
import { ErrorLine, Loaded, Table, Tabs, useAction, useResource } from '../ui.jsx';

const ACTIONS = [
  ['PROMOTE', 'Promote'],
  ['DETAIN', 'Detain'],
  ['GRADUATE', 'Graduate'],
];

function Select({ label, value, onChange, options, placeholder }) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Roster({ client, from, sessions, sections, done }) {
  const roster = useResource(
    client,
    `/students?sectionId=${from.sectionId}&status=ACTIVE&limit=100&sortBy=fullName&sortOrder=asc`,
  );
  const [choice, setChoice] = useState({});
  const [toSessionId, setToSessionId] = useState('');
  const [toSectionId, setToSectionId] = useState('');
  const [detainSectionId, setDetainSectionId] = useState(from.sectionId);
  const action = useAction(done);
  const promoteTargets = sections.filter((s) => s.standardId !== from.standardId);
  const detainTargets = sections.filter((s) => s.standardId === from.standardId);
  return (
    <Loaded resource={roster} what="the students">
      {({ data: students }) => {
        if (!students.length) return <p className="empty">No active students in {from.label}.</p>;
        const actionOf = (id) => choice[id] ?? 'PROMOTE';
        const count = (a) => students.filter((s) => actionOf(s.id) === a).length;
        const submit = () => {
          const summary = ACTIONS.map(([a, l]) => `${l}: ${count(a)}`).join(', ');
          if (!window.confirm(`Move ${students.length} students of ${from.label}? ${summary}. This cannot be undone.`))
            return;
          action.run(async () => {
            const { data: result } = await client.call('/students/promotions', {
              method: 'POST',
              body: {
                fromSectionId: from.sectionId,
                ...(toSessionId ? { toSessionId } : {}),
                ...(toSectionId ? { toSectionId } : {}),
                ...(count('DETAIN') ? { detainSectionId } : {}),
                students: students.map((s) => ({ studentId: s.id, action: actionOf(s.id) })),
              },
            });
            return `${result.from}: ${result.promoted} promoted, ${result.detained} detained, ${result.graduated} graduated.`;
          });
        };
        return (
          <>
            <div className="form-grid">
              <Select
                label="Next session"
                value={toSessionId}
                onChange={setToSessionId}
                options={toOptions(sessions)}
                placeholder="Select session"
              />
              <Select
                label="Promote to"
                value={toSectionId}
                onChange={setToSectionId}
                options={promoteTargets.map((s) => ({ value: s.sectionId, label: s.label }))}
                placeholder="Select section"
              />
              <Select
                label="Detained students stay in"
                value={detainSectionId}
                onChange={setDetainSectionId}
                options={detainTargets.map((s) => ({ value: s.sectionId, label: s.label }))}
                placeholder="Select section"
              />
            </div>
            <Table
              columns={[
                { key: 'rollNumber', title: 'Roll', render: (_, s) => s.rollNumber ?? '—' },
                { key: 'fullName', title: 'Student', render: (_, s) => `${s.fullName} (${s.studentCode})` },
                {
                  key: 'action',
                  title: 'Decision',
                  render: (_, s) => (
                    <select
                      aria-label={`Decision for ${s.fullName}`}
                      value={actionOf(s.id)}
                      onChange={(e) => setChoice((c) => ({ ...c, [s.id]: e.target.value }))}
                    >
                      {ACTIONS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  ),
                },
              ]}
              rows={students}
            />
            <ErrorLine error={action.error} />
            <div className="toolbar">
              <span>{ACTIONS.map(([a, l]) => `${l} ${count(a)}`).join(' · ')}</span>
              <button className="primary" disabled={action.busy} onClick={submit}>
                {action.busy ? 'Saving…' : 'Confirm promotion'}
              </button>
            </div>
          </>
        );
      }}
    </Loaded>
  );
}

function PromoteTab({ client, options, groups, done }) {
  const [key, setKey] = useState('');
  const [revision, setRevision] = useState(0);
  const from = groups.find((g) => g.key === key);
  if (!groups.length) return <p className="empty">Add classes and sections first.</p>;
  return (
    <>
      <p className="muted">
        Pick a section, then decide for each student. Promoted and detained students move to the next session and get
        new roll numbers there; graduated students become alumni. Each student can leave a session only once.
      </p>
      <div className="toolbar">
        <Select
          label="From section"
          value={key}
          onChange={setKey}
          options={groups.map((g) => ({ value: g.key, label: g.label }))}
          placeholder="Select section"
        />
      </div>
      {from && (
        <Roster
          key={from.key + revision}
          client={client}
          from={from}
          sessions={options.sessions}
          sections={groups}
          done={(message) => {
            setRevision((r) => r + 1);
            done(message);
          }}
        />
      )}
    </>
  );
}

function RollNumbersTab({ client, context, groups, done }) {
  const [key, setKey] = useState('');
  const [order, setOrder] = useState('NAME');
  const action = useAction(done);
  const group = groups.find((g) => g.key === key);
  const what = isSchool(context) ? 'section' : 'batch';
  if (!groups.length)
    return <p className="empty">Add {isSchool(context) ? 'classes and sections' : 'courses and batches'} first.</p>;
  return (
    <>
      <p className="muted">Numbers every active student of the {what} 1, 2, 3… Existing roll numbers are replaced.</p>
      <div className="toolbar">
        <Select
          label={isSchool(context) ? 'Section' : 'Batch'}
          value={key}
          onChange={setKey}
          options={groups.map((g) => ({ value: g.key, label: g.label }))}
          placeholder={`Select ${what}`}
        />
        <Select
          label="Order"
          value={order}
          onChange={setOrder}
          options={[
            { value: 'NAME', label: 'By name' },
            { value: 'ADMISSION', label: 'By admission date' },
          ]}
        />
        <button
          className="primary"
          disabled={!group || action.busy}
          onClick={() =>
            window.confirm(`Replace the roll numbers of ${group.label}?`) &&
            action.run(async () => {
              const [field, id] = groupQuery(group).split('=');
              const { data: result } = await client.call('/students/roll-numbers', {
                method: 'POST',
                body: { [field]: id, order },
              });
              return `${result.label}: ${result.assigned} roll numbers assigned.`;
            })
          }
        >
          Assign roll numbers
        </button>
      </div>
      <ErrorLine error={action.error} />
    </>
  );
}

function HistoryTab({ client, options, revision }) {
  const [sessionId, setSessionId] = useState('');
  const resource = useResource(client, `/students/promotions${sessionId ? `?sessionId=${sessionId}` : ''}`, revision);
  return (
    <>
      <div className="toolbar">
        <Select
          label="Leaving session"
          value={sessionId}
          onChange={setSessionId}
          options={toOptions(options.sessions)}
          placeholder="All sessions"
        />
      </div>
      <Loaded resource={resource} what="the promotion history">
        {(rows) => (
          <Table
            columns={[
              { key: 'studentName', title: 'Student', render: (_, r) => `${r.studentName} (${r.studentCode})` },
              { key: 'action', title: 'Decision', render: (_, r) => humanize(r.action) },
              { key: 'from', title: 'From', render: (_, r) => `${r.fromClass ?? '—'}, ${r.fromSession ?? '—'}` },
              { key: 'to', title: 'To', render: (_, r) => (r.toClass ? `${r.toClass}, ${r.toSession}` : 'Alumni') },
              { key: 'createdAt', title: 'On', render: (_, r) => formatDate(r.createdAt) },
            ]}
            rows={rows}
            empty="No promotions recorded yet."
          />
        )}
      </Loaded>
    </>
  );
}

/** Year-end promotion (schools), roll numbers and the promotion history. */
export function PromotionPage({ client, context }) {
  const school = isSchool(context);
  const options = useAcademicOptions(client, context);
  const [tab, setTab] = useState(school ? 'promote' : 'roll');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const done = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const groups = groupOptions(context, options);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{school ? 'Promotion & roll numbers' : 'Roll numbers'}</h1>
          <p>
            {school
              ? 'Move students to the next class at year end, and number each class.'
              : 'Number the students of each batch.'}
          </p>
        </div>
      </header>
      {school && (
        <Tabs
          tabs={[
            ['promote', 'Promote'],
            ['roll', 'Roll numbers'],
            ['history', 'History'],
          ]}
          active={tab}
          onChange={(t) => {
            setTab(t);
            setNotice('');
          }}
        />
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {!options ? (
        <p className="empty">Loading…</p>
      ) : tab === 'promote' ? (
        <PromoteTab client={client} options={options} groups={groups} done={done} />
      ) : tab === 'roll' ? (
        <RollNumbersTab client={client} context={context} groups={groups} done={done} />
      ) : (
        <HistoryTab client={client} options={options} revision={revision} />
      )}
    </>
  );
}
