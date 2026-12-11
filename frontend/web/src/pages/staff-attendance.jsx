import React, { useState } from 'react';

import { formatDate, humanize, todayInIndia } from '../format.js';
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
  cell,
  useAction,
  useResource,
} from '../ui.jsx';
import { minutesText } from './staff-checkin.jsx';

const timeOf = (value) =>
  value
    ? new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value))
    : '—';
const clock = (value) =>
  value
    ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }).format(
        new Date(value),
      )
    : '—';

function Evidence({ client, recordId }) {
  const resource = useResource(client, `/staff-attendance/records/${recordId}/evidence`);
  return (
    <Loaded resource={resource} what="evidence">
      {(ev) =>
        ev.purgedAt ? (
          <p className="help">
            Photos and exact locations were deleted on {formatDate(ev.purgedAt)} (retention period).
          </p>
        ) : (
          <div className="evidence">
            {['checkIn', 'checkOut'].map((k) => (
              <figure key={k}>
                {ev[k].photo ? (
                  <img src={ev[k].photo.url} alt={`${humanize(k)} photo`} />
                ) : (
                  <div className="no-photo" />
                )}
                <figcaption>
                  <strong>{k === 'checkIn' ? 'Check-in' : 'Check-out'}</strong>
                  {ev[k].latitude != null ? (
                    <>
                      <br />
                      {ev[k].latitude.toFixed(6)}, {ev[k].longitude.toFixed(6)}
                      <br />
                      {ev[k].distanceM} m away · ±{Math.round(ev[k].accuracyM)} m
                    </>
                  ) : (
                    <>
                      <br />—
                    </>
                  )}
                </figcaption>
              </figure>
            ))}
            <p className="help">Links expire in a few minutes. Each view is recorded in the audit log.</p>
          </div>
        )
      }
    </Loaded>
  );
}

function RecordDetail({ client, context, recordId, close }) {
  const resource = useResource(client, `/staff-attendance/records/${recordId}`);
  const [showEvidence, setShowEvidence] = useState(false);
  return (
    <Modal title="Attendance record" close={close} wide>
      <Loaded resource={resource} what="the record">
        {(r) => (
          <div className="detail">
            <Facts
              items={[
                ['Staff member', r.memberName],
                ['Date', formatDate(r.attendanceDate)],
                ['Check-in', timeOf(r.checkInAt)],
                ['Check-out', timeOf(r.checkOutAt)],
                ['Worked', minutesText(r.workedMinutes)],
                ['Status', <Badge key="s" value={r.status} />],
                ['Verification', <Badge key="v" value={r.verificationStatus} />],
                ['Flags', r.integrityFlags.length ? r.integrityFlags.map(humanize).join(', ') : 'None'],
                [
                  'Distance',
                  r.checkInDistanceM != null ? `${r.checkInDistanceM} m in · ${r.checkOutDistanceM ?? '—'} m out` : '—',
                ],
              ]}
            />
            {r.hasEvidence && can(context, P.VIEW_STAFF_EVIDENCE) && !showEvidence && (
              <button onClick={() => setShowEvidence(true)}>View photos and location</button>
            )}
            {showEvidence && <Evidence client={client} recordId={r.id} />}
            <h3>History</h3>
            <Table
              columns={[
                { key: 'createdAt', title: 'When', render: timeOf },
                { key: 'action', title: 'Event', render: humanize },
                { key: 'actor', title: 'By' },
                { key: 'reason', title: 'Reason' },
              ]}
              rows={r.history}
            />
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

function Records({ client, context }) {
  const [from, setFrom] = useState(todayInIndia());
  const [to, setTo] = useState(todayInIndia());
  const [flagged, setFlagged] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const resource = useResource(
    client,
    `/staff-attendance/records?from=${from}&to=${to}&page=${page}${flagged ? '&flagged=true' : ''}`,
  );
  return (
    <>
      <div className="filters">
        <label>
          From
          <input type="date" value={from} max={to} onChange={(e) => (setFrom(e.target.value), setPage(1))} />
        </label>
        <label>
          To
          <input type="date" value={to} min={from} onChange={(e) => (setTo(e.target.value), setPage(1))} />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={flagged} onChange={(e) => (setFlagged(e.target.checked), setPage(1))} />{' '}
          Flagged only
        </label>
      </div>
      <Loaded resource={resource} what="records">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'memberName', title: 'Staff member' },
                { key: 'attendanceDate', title: 'Date', render: cell.date },
                { key: 'checkInAt', title: 'In', render: clock },
                { key: 'checkOutAt', title: 'Out', render: clock },
                { key: 'workedMinutes', title: 'Worked', render: minutesText },
                { key: 'status', title: 'Status', render: cell.status },
                { key: 'verificationStatus', title: 'Check', render: cell.status },
              ]}
              rows={rows}
              actions={(row) => <button onClick={() => setOpen(row.id)}>Details</button>}
              empty="No staff attendance in this period."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {open && <RecordDetail client={client} context={context} recordId={open} close={() => setOpen(null)} />}
    </>
  );
}

function Summary({ client }) {
  const first = `${todayInIndia().slice(0, 8)}01`;
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(todayInIndia());
  const resource = useResource(client, `/staff-attendance/summary?from=${from}&to=${to}`);
  return (
    <>
      <div className="filters">
        <label>
          From
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <Loaded resource={resource} what="the summary">
        {(data) => (
          <Table
            columns={[
              { key: 'memberName', title: 'Staff member' },
              { key: 'daysPresent', title: 'Days present' },
              { key: 'late', title: 'Late' },
              { key: 'halfDays', title: 'Half days' },
              { key: 'missingCheckouts', title: 'Missed check-outs' },
              { key: 'flagged', title: 'Flagged' },
              { key: 'corrected', title: 'Corrected' },
              { key: 'workedMinutes', title: 'Worked', render: minutesText },
            ]}
            rows={data.members.map((m) => ({ ...m, id: m.memberId }))}
            empty="No staff attendance in this period."
          />
        )}
      </Loaded>
    </>
  );
}

function Corrections({ client }) {
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [deciding, setDeciding] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(
    client,
    `/staff-attendance/corrections?page=${page}${status ? `&status=${status}` : ''}`,
    revision,
  );
  return (
    <>
      <div className="filters">
        <label>
          Status
          <select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </label>
      </div>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="correction requests">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'memberName', title: 'Staff member' },
                { key: 'attendanceDate', title: 'Date', render: cell.date },
                { key: 'requestedCheckInAt', title: 'In', render: clock },
                { key: 'requestedCheckOutAt', title: 'Out', render: clock },
                { key: 'reason', title: 'Reason' },
                { key: 'status', title: 'Status', render: cell.status },
              ]}
              rows={rows}
              actions={(row) =>
                row.status === 'PENDING' && (
                  <>
                    <button onClick={() => setDeciding({ row, decision: 'APPROVED' })}>Approve</button>
                    <button className="danger" onClick={() => setDeciding({ row, decision: 'REJECTED' })}>
                      Reject
                    </button>
                  </>
                )
              }
              empty="No correction requests."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {deciding && (
        <FormModal
          title={deciding.decision === 'APPROVED' ? 'Approve correction' : 'Reject correction'}
          description={`${deciding.row.memberName}, ${formatDate(deciding.row.attendanceDate)}: ${clock(deciding.row.requestedCheckInAt)} – ${clock(deciding.row.requestedCheckOutAt)}. A reason is required and is kept in the audit log.`}
          fields={[{ name: 'reason', label: 'Reason', type: 'textarea', max: 1000 }]}
          submitLabel={deciding.decision === 'APPROVED' ? 'Approve' : 'Reject'}
          close={() => setDeciding(null)}
          onSubmit={async ({ reason }) => {
            await client.call(`/staff-attendance/corrections/${deciding.row.id}/decision`, {
              method: 'POST',
              body: { decision: deciding.decision, reason, version: deciding.row.version },
            });
            setNotice(`Correction ${deciding.decision === 'APPROVED' ? 'approved' : 'rejected'}.`);
            setDeciding(null);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

const SETTINGS_FIELDS = [
  { name: 'latitude', label: 'Latitude', type: 'number', help: 'Decimal degrees, e.g. 28.613900' },
  { name: 'longitude', label: 'Longitude', type: 'number' },
  { name: 'allowedRadiusMeters', label: 'Allowed radius (m)', type: 'number', min: 10, max: 5000 },
  { name: 'maxGpsAccuracyMeters', label: 'Required GPS accuracy (m)', type: 'number', min: 5, max: 500 },
  { name: 'workingStartTime', label: 'Work starts', type: 'time' },
  { name: 'workingEndTime', label: 'Work ends', type: 'time' },
  { name: 'checkInWindowStart', label: 'Check-in opens', type: 'time' },
  { name: 'checkInWindowEnd', label: 'Check-in closes', type: 'time' },
  { name: 'lateThresholdMinutes', label: 'Late after (minutes)', type: 'number', min: 0, max: 240 },
  { name: 'halfDayThresholdMinutes', label: 'Half day below (minutes worked)', type: 'number', min: 60, max: 720 },
  { name: 'breakDurationMinutes', label: 'Break (minutes)', type: 'number', min: 0, max: 180 },
  { name: 'evidenceRetentionDays', label: 'Keep photos for (days)', type: 'number', min: 30, max: 1825 },
  { name: 'allowMultipleShifts', label: 'Allow more than one shift a day', type: 'checkbox', optional: true },
  {
    name: 'privacyNoticeText',
    label: 'Privacy notice shown to staff',
    type: 'textarea',
    max: 2000,
    help: 'Changing it asks every staff member to accept it again.',
  },
];

function Settings({ client }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/staff-attendance/settings', revision);
  const locate = useAction(setNotice);
  return (
    <Loaded resource={resource} what="settings">
      {(s) => (
        <>
          {!s.configured && (
            <p className="notice">
              Set the institute location to let staff check in. Stand at the entrance and use your current location.
            </p>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          <SettingsForm
            key={s.version}
            settings={s}
            locate={locate}
            onSubmit={async (payload) => {
              const changes = { version: s.version };
              for (const [k, v] of Object.entries(payload)) if (v !== s[k]) changes[k] = v;
              if (changes.latitude !== undefined || changes.longitude !== undefined) {
                changes.latitude = payload.latitude;
                changes.longitude = payload.longitude;
              }
              if (Object.keys(changes).length < 2) {
                setNotice('Nothing changed.');
                return;
              }
              await client.call('/staff-attendance/settings', { method: 'PUT', body: changes });
              setNotice('Attendance settings saved.');
              setRevision((r) => r + 1);
            }}
          />
          <p className="help">
            Privacy notice version {s.privacyNoticeVersion} · Timezone {s.timezone}
          </p>
        </>
      )}
    </Loaded>
  );
}

/** Settings form on the page (not a modal), with a "use my current location" helper. */
function SettingsForm({ settings, onSubmit, locate }) {
  const initial = Object.fromEntries(
    SETTINGS_FIELDS.map((f) => [
      f.name,
      settings[f.name] == null ? '' : f.type === 'number' ? String(settings[f.name]) : settings[f.name],
    ]),
  );
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const setValue = (name, value) => setValues((v) => ({ ...v, [name]: value }));

  const useHere = () =>
    locate.run(
      () =>
        new Promise((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(
            (p) => {
              setValue('latitude', p.coords.latitude.toFixed(7));
              setValue('longitude', p.coords.longitude.toFixed(7));
              resolve(`Location set (accurate to ${Math.round(p.coords.accuracy)} m). Save to apply.`);
            },
            () => reject(new Error('Your location could not be read. Allow location access and try again.')),
            { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
          ),
        ),
    );

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = {};
      for (const f of SETTINGS_FIELDS) {
        const v = values[f.name];
        if (f.type === 'checkbox') payload[f.name] = Boolean(v);
        else if (v === '' || v == null) continue;
        else payload[f.name] = f.type === 'number' ? Number(v) : v;
      }
      await onSubmit(payload);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="editor settings-form" onSubmit={submit}>
      <div className="locate">
        <button type="button" onClick={useHere} disabled={locate.busy}>
          {locate.busy ? 'Locating…' : 'Use my current location'}
        </button>
        <ErrorLine error={locate.error} />
      </div>
      <div className="grid-fields">
        {SETTINGS_FIELDS.map((f) =>
          f.type === 'checkbox' ? (
            <label key={f.name} className="checkbox">
              <input
                type="checkbox"
                checked={Boolean(values[f.name])}
                onChange={(e) => setValue(f.name, e.target.checked)}
              />{' '}
              {f.label}
            </label>
          ) : (
            <label key={f.name} className={f.type === 'textarea' ? 'wide' : undefined}>
              {f.label}
              {f.type === 'textarea' ? (
                <textarea maxLength={f.max} value={values[f.name]} onChange={(e) => setValue(f.name, e.target.value)} />
              ) : (
                <input
                  type={f.type}
                  step={f.name === 'latitude' || f.name === 'longitude' ? 'any' : undefined}
                  min={f.min}
                  max={f.max}
                  value={values[f.name]}
                  onChange={(e) => setValue(f.name, e.target.value)}
                />
              )}
              {f.help && <small className="help">{f.help}</small>}
            </label>
          ),
        )}
      </div>
      <ErrorLine error={error} />
      <button className="primary" disabled={busy}>
        {busy ? 'Saving…' : 'Save settings'}
      </button>
    </form>
  );
}

export function StaffAttendancePage({ client, context }) {
  const tabs = [
    ['records', 'Records'],
    ['summary', 'Summary'],
    ...(can(context, P.APPROVE_STAFF_CORRECTIONS) ? [['corrections', 'Corrections']] : []),
    ...(can(context, P.MANAGE_STAFF_ATTENDANCE) ? [['settings', 'Settings']] : []),
  ];
  const [tab, setTab] = useState('records');
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Staff attendance</h1>
          <p>GPS and live-photo check-ins, corrections and monthly totals.</p>
        </div>
      </header>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'records' && <Records client={client} context={context} />}
      {tab === 'summary' && <Summary client={client} />}
      {tab === 'corrections' && <Corrections client={client} />}
      {tab === 'settings' && <Settings client={client} />}
    </>
  );
}
