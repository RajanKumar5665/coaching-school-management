import React, { useEffect, useState } from 'react';

import { formatCount, formatDate, humanize, todayInIndia } from '../format.js';
import { P, can } from '../permissions.js';
import { ErrorLine, FormModal, Loaded, Pager, Table, Tabs, cell, useAction, useResource } from '../ui.jsx';

const MARKS = [
  ['PRESENT', 'P'],
  ['ABSENT', 'A'],
  ['LATE', 'L'],
];

const dayName = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long' }) : 'Date');
const initialsOf = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

const groupKey = (g) => (g.sectionId ? `sectionId=${g.sectionId}` : `batchId=${g.batchId}`);
const groupBody = (g) => (g.sectionId ? { sectionId: g.sectionId } : { batchId: g.batchId });

function GroupPicker({ groups, value, onChange }) {
  return (
    <select
      aria-label="Class or batch"
      value={value ? groupKey(value) : ''}
      onChange={(e) => onChange(groups.find((g) => groupKey(g) === e.target.value))}
    >
      <option value="">Choose a class or batch</option>
      {groups.map((g) => (
        <option key={groupKey(g)} value={groupKey(g)}>
          {g.name}
        </option>
      ))}
    </select>
  );
}

/** Subject-wise mode: the subjects of the chosen class or batch that the caller may take attendance for. */
function SubjectPicker({ client, group, value, onChange }) {
  const subjects = useResource(client, group ? `/attendance/subjects?${groupKey(group)}` : null);
  const list = subjects?.payload?.data ?? [];
  useEffect(() => {
    if (list.length === 1 && value !== list[0].id) onChange(list[0].id);
  }, [list, value, onChange]);
  if (!group) return null;
  return (
    <select aria-label="Subject" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">
        {subjects ? (list.length ? 'Choose a subject' : 'No subject you teach here') : 'Loading subjects…'}
      </option>
      {list.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

/** Query part for the slot: the group, and the subject in subject-wise mode (null until one is chosen). */
const slotQuery = (mode, group, subjectId) =>
  !group
    ? null
    : mode === 'SUBJECT'
      ? subjectId
        ? `${groupKey(group)}&subjectId=${subjectId}`
        : null
      : groupKey(group);

function Register({ client, groups, mode }) {
  const [group, setGroup] = useState(groups.length === 1 ? groups[0] : null);
  const [subjectId, setSubjectId] = useState('');
  const [date, setDate] = useState(todayInIndia());
  const [revision, setRevision] = useState(0);
  const [marks, setMarks] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [correcting, setCorrecting] = useState(null);
  const [show, setShow] = useState('ALL');
  const [find, setFind] = useState('');
  const slot = slotQuery(mode, group, subjectId);
  const resource = useResource(client, slot && date ? `/attendance/roster?date=${date}&${slot}` : null, revision);
  const students = resource?.payload?.data.students;

  // Start from what is saved; unmarked students default to present so a full class is one click.
  useEffect(() => {
    if (students) setMarks(Object.fromEntries(students.map((s) => [s.studentId, s.status ?? 'PRESENT'])));
  }, [students]);

  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { data } = await client.call('/attendance', {
        method: 'POST',
        body: {
          date,
          ...groupBody(group),
          ...(mode === 'SUBJECT' && { subjectId }),
          entries: students.map((s) => ({ studentId: s.studentId, status: marks[s.studentId] })),
        },
      });
      setNotice(`Saved: ${formatCount(data.created)} new, ${formatCount(data.updated)} updated.`);
      setRevision((r) => r + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const counts = Object.values(marks).reduce((acc, m) => ({ ...acc, [m]: (acc[m] ?? 0) + 1 }), {});
  const total = students?.length ?? 0;
  const unsaved = (students ?? []).filter((st) => !st.attendanceId || st.status !== marks[st.studentId]).length;
  const markAll = (value) => setMarks(Object.fromEntries((students ?? []).map((st) => [st.studentId, value])));
  const shown = (students ?? []).filter(
    (st) =>
      (show === 'ALL' || marks[st.studentId] === show) &&
      (!find || `${st.fullName} ${st.rollNumber ?? ''} ${st.studentCode}`.toLowerCase().includes(find.toLowerCase())),
  );
  const share = (value) => (total ? ((counts[value] ?? 0) / total) * 100 : 0);
  return (
    <>
      <div className="att-toolbar">
        <label className="att-pick">
          <small>Class or batch</small>
          <GroupPicker
            groups={groups}
            value={group}
            onChange={(next) => {
              setGroup(next);
              setSubjectId('');
            }}
          />
        </label>
        {mode === 'SUBJECT' && (
          <label className="att-pick">
            <small>Subject</small>
            <SubjectPicker client={client} group={group} value={subjectId} onChange={setSubjectId} />
          </label>
        )}
        <label className="att-pick">
          <small>{dayName(date)}</small>
          <input
            type="date"
            aria-label="Date"
            value={date}
            max={todayInIndia()}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>
      {!slot ? (
        <div className="att-empty">
          <span aria-hidden="true">✓</span>
          <strong>{group ? 'Choose the subject of this lesson' : 'Choose a class or batch'}</strong>
          <p>Everyone starts as present, so a full class is one click on Save.</p>
        </div>
      ) : (
        <Loaded resource={resource} what="roster">
          {({ students: rows }) =>
            rows.length === 0 ? (
              <p className="empty">No active students in this group.</p>
            ) : (
              <>
                <section className="att-summary" aria-label="Today's count">
                  {MARKS.map(([value]) => (
                    <button
                      key={value}
                      type="button"
                      className={'att-stat ' + value.toLowerCase() + (show === value ? ' on' : '')}
                      aria-pressed={show === value}
                      onClick={() => setShow(show === value ? 'ALL' : value)}
                    >
                      <strong>{formatCount(counts[value] ?? 0)}</strong>
                      <small>{humanize(value)}</small>
                    </button>
                  ))}
                  <div className="att-stat total">
                    <strong>{formatCount(total)}</strong>
                    <small>Students</small>
                  </div>
                  <div className="att-bar" aria-hidden="true">
                    <span className="present" style={{ width: share('PRESENT') + '%' }} />
                    <span className="late" style={{ width: share('LATE') + '%' }} />
                    <span className="absent" style={{ width: share('ABSENT') + '%' }} />
                  </div>
                </section>
                <div className="att-tools">
                  <input
                    type="search"
                    aria-label="Find a student"
                    placeholder="Find by name or roll number"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                  />
                  {show !== 'ALL' && (
                    <button type="button" className="chip-button" onClick={() => setShow('ALL')}>
                      Showing {humanize(show).toLowerCase()} only ✕
                    </button>
                  )}
                  <span className="spacer" />
                  <button type="button" onClick={() => markAll('PRESENT')}>
                    All present
                  </button>
                  <button type="button" onClick={() => markAll('ABSENT')}>
                    All absent
                  </button>
                </div>
                <p className="att-hint">Tap a student to switch between present and absent.</p>
                <div className="att-grid">
                  {shown.map((st, index) => {
                    const mark = marks[st.studentId] ?? 'PRESENT';
                    return (
                      <article
                        key={st.studentId}
                        className={'att-card ' + mark.toLowerCase()}
                        style={{ animationDelay: Math.min(index, 20) * 18 + 'ms' }}
                      >
                        <button
                          type="button"
                          className="att-who"
                          aria-label={`${st.fullName}: ${humanize(mark)}. Switch`}
                          onClick={() =>
                            setMarks((m) => ({ ...m, [st.studentId]: mark === 'PRESENT' ? 'ABSENT' : 'PRESENT' }))
                          }
                        >
                          <span className="att-avatar">{initialsOf(st.fullName)}</span>
                          <span className="att-name">
                            <strong>{st.fullName}</strong>
                            <small>
                              {st.rollNumber ? `Roll ${st.rollNumber} · ` : ''}
                              {st.studentCode}
                            </small>
                          </span>
                          {st.attendanceId && st.status === mark && <span className="att-saved">Saved</span>}
                        </button>
                        <div className="marks" role="radiogroup" aria-label={`Attendance for ${st.fullName}`}>
                          {MARKS.map(([value, short]) => (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={mark === value}
                              title={humanize(value)}
                              className={'mark ' + value.toLowerCase() + (mark === value ? ' on' : '')}
                              onClick={() => setMarks((m) => ({ ...m, [st.studentId]: value }))}
                            >
                              {short}
                            </button>
                          ))}
                        </div>
                        {st.attendanceId && (
                          <button type="button" className="link att-correct" onClick={() => setCorrecting(st)}>
                            Request correction
                          </button>
                        )}
                      </article>
                    );
                  })}
                  {shown.length === 0 && <p className="empty">Nobody matches.</p>}
                </div>
                <footer className="att-save">
                  <span>
                    <strong>
                      {formatCount(counts.PRESENT ?? 0)} present · {formatCount(counts.ABSENT ?? 0)} absent ·{' '}
                      {formatCount(counts.LATE ?? 0)} late
                    </strong>
                    <small>
                      {unsaved
                        ? `${formatCount(unsaved)} not saved yet · ${formatDate(date)}`
                        : `All saved for ${formatDate(date)}`}
                    </small>
                  </span>
                  <button className="primary" disabled={busy || !unsaved} onClick={save}>
                    {busy ? 'Saving…' : unsaved ? 'Save attendance' : 'Saved ✓'}
                  </button>
                </footer>
              </>
            )
          }
        </Loaded>
      )}
      <ErrorLine error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {correcting && (
        <FormModal
          title={`Correct ${correcting.fullName} on ${formatDate(date)}`}
          description={`Currently ${humanize(correcting.status)}. Saved records past the edit window change only through an approved correction.`}
          fields={[
            {
              name: 'requestedStatus',
              label: 'Should be',
              type: 'select',
              options: MARKS.filter(([v]) => v !== correcting.status).map(([v]) => ({ value: v, label: humanize(v) })),
            },
            { name: 'reason', label: 'Reason', type: 'textarea', max: 500 },
          ]}
          close={() => setCorrecting(null)}
          onSubmit={async (payload) => {
            await client.call('/attendance/corrections', {
              method: 'POST',
              body: { ...payload, attendanceId: correcting.attendanceId },
            });
            setCorrecting(null);
            setNotice('Correction requested.');
          }}
        />
      )}
    </>
  );
}

function MonthlyReport({ client, groups, mode }) {
  const [group, setGroup] = useState(groups.length === 1 ? groups[0] : null);
  const [subjectId, setSubjectId] = useState('');
  const [month, setMonth] = useState(todayInIndia().slice(0, 7));
  const slot = slotQuery(mode, group, subjectId);
  const resource = useResource(client, slot && month ? `/attendance/report?month=${month}&${slot}` : null);
  return (
    <>
      <div className="filters">
        <GroupPicker
          groups={groups}
          value={group}
          onChange={(next) => {
            setGroup(next);
            setSubjectId('');
          }}
        />
        {mode === 'SUBJECT' && (
          <SubjectPicker client={client} group={group} value={subjectId} onChange={setSubjectId} />
        )}
        <input type="month" aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {slot ? (
        <Loaded resource={resource} what="report">
          {({ students }) => (
            <Table
              columns={[
                { key: 'studentCode', title: 'Code' },
                { key: 'fullName', title: 'Name' },
                { key: 'present', title: 'Present' },
                { key: 'late', title: 'Late' },
                { key: 'absent', title: 'Absent' },
                { key: 'markedDays', title: 'Days marked' },
                { key: 'attendancePercent', title: 'Attendance', render: (v) => (v == null ? '—' : `${v}%`) },
              ]}
              rows={students.map((s) => ({ ...s, id: s.studentId }))}
              empty="No students in this group."
            />
          )}
        </Loaded>
      ) : (
        <p className="empty">{group ? 'Choose a subject.' : 'Choose a class or batch.'}</p>
      )}
    </>
  );
}

function Corrections({ client, context }) {
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [deciding, setDeciding] = useState(null);
  const resource = useResource(client, `/attendance/corrections?status=${status}&page=${page}`, revision);
  const decide = can(context, P.MANAGE_STUDENTS);
  return (
    <>
      <Tabs
        tabs={[
          ['PENDING', 'Pending'],
          ['APPROVED', 'Approved'],
          ['REJECTED', 'Rejected'],
        ]}
        active={status}
        onChange={(next) => {
          setStatus(next);
          setPage(1);
        }}
      />
      <Loaded resource={resource} what="corrections">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'studentName', title: 'Student' },
                { key: 'date', title: 'Day', render: cell.date },
                { key: 'currentStatus', title: 'Recorded', render: humanize },
                { key: 'requestedStatus', title: 'Requested', render: humanize },
                { key: 'reason', title: 'Reason' },
                { key: 'status', title: 'Status', render: cell.status },
              ]}
              rows={rows}
              actions={
                decide && status === 'PENDING' && ((row) => <button onClick={() => setDeciding(row)}>Decide</button>)
              }
              empty="No corrections."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {deciding && (
        <FormModal
          title={`Correction for ${deciding.studentName}`}
          description={`${formatDate(deciding.date)}: ${humanize(deciding.currentStatus)} → ${humanize(deciding.requestedStatus)}. ${deciding.reason}`}
          fields={[
            {
              name: 'status',
              label: 'Decision',
              type: 'select',
              options: [
                { value: 'APPROVED', label: 'Approve and update the record' },
                { value: 'REJECTED', label: 'Reject' },
              ],
            },
            { name: 'note', label: 'Note', type: 'textarea', optional: true, max: 500 },
          ]}
          close={() => setDeciding(null)}
          onSubmit={async (payload) => {
            await client.call(`/attendance/corrections/${deciding.id}/decision`, {
              method: 'POST',
              body: { ...payload, version: deciding.version },
            });
            setDeciding(null);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

const MODE_TEXT = {
  DAILY: 'Once a day per class or batch.',
  SUBJECT: 'Per subject: each lesson is marked by the subject teacher (or the class teacher).',
};

function Settings({ client, settings, saved }) {
  const [mode, setMode] = useState(settings.mode);
  const action = useAction(saved);
  return (
    <div className="editor narrow">
      <p>How student attendance is taken. Changing it keeps earlier records as they were taken.</p>
      {Object.entries(MODE_TEXT).map(([value, text]) => (
        <label key={value} className="checkbox">
          <input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} />{' '}
          <strong>{value === 'DAILY' ? 'Daily' : 'Subject-wise'}</strong> — {text}
        </label>
      ))}
      <ErrorLine error={action.error} />
      <button
        className="primary"
        disabled={action.busy || mode === settings.mode}
        onClick={() =>
          action.run(
            () => client.call('/attendance/settings', { method: 'PUT', body: { mode, version: settings.version } }),
            'Attendance settings saved.',
          )
        }
      >
        Save
      </button>
    </div>
  );
}

export function AttendancePage({ client, context }) {
  const [tab, setTab] = useState('register');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const groups = useResource(client, '/attendance/groups');
  const settings = useResource(client, '/attendance/settings', revision)?.payload?.data;
  const mode = settings?.mode ?? 'DAILY';
  const manage = can(context, P.MANAGE_STUDENTS);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Attendance</h1>
          <p>
            {mode === 'SUBJECT'
              ? 'Subject-wise student attendance by class or batch.'
              : 'Daily student attendance by class or batch.'}
          </p>
        </div>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Tabs
        tabs={[
          ['register', 'Take attendance'],
          ['report', 'Monthly report'],
          ['corrections', 'Corrections'],
          ...(manage ? [['settings', 'Settings']] : []),
        ]}
        active={tab}
        onChange={setTab}
      />
      {!settings ? (
        <p className="empty">Loading…</p>
      ) : tab === 'settings' ? (
        <Settings
          key={settings.version}
          client={client}
          settings={settings}
          saved={(message) => {
            setNotice(message);
            setRevision((r) => r + 1);
          }}
        />
      ) : tab === 'corrections' ? (
        <Corrections client={client} context={context} />
      ) : (
        <Loaded resource={groups} what="classes">
          {(list) =>
            list.length === 0 ? (
              <p className="empty">
                {can(context, P.MANAGE_STUDENTS)
                  ? 'Create sections or batches first, under Classes & batches.'
                  : 'You are not assigned to any class yet. Ask the institute owner to assign you.'}
              </p>
            ) : tab === 'register' ? (
              <Register key={mode} client={client} groups={list} mode={mode} />
            ) : (
              <MonthlyReport key={mode} client={client} groups={list} mode={mode} />
            )
          }
        </Loaded>
      )}
    </>
  );
}
