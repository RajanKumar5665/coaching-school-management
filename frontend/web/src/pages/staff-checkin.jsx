import React, { useEffect, useRef, useState } from 'react';

import { formatDate, todayInIndia } from '../format.js';
import { Badge, ErrorLine, FormModal, Loaded, Pager, Table, cell, useResource } from '../ui.jsx';

/**
 * Phone-friendly staff check-in / check-out (Phase 3A). The browser supplies GPS and a live
 * front-camera photo (no gallery picker); the server checks everything again and decides.
 */

const timeOf = (value, timeZone = 'Asia/Kolkata') =>
  value
    ? new Intl.DateTimeFormat('en-IN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: true }).format(
        new Date(value),
      )
    : '—';

export const minutesText = (value) => (value == null ? '—' : `${Math.floor(value / 60)} h ${value % 60} min`);

/** 'YYYY-MM-DD' + 'HH:MM' in an IANA timezone -> ISO instant. */
export const zonedIso = (date, time, timeZone) => {
  const naive = Date.parse(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(naive))
      .map((p) => [p.type, p.value]),
  );
  const asLocal = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return new Date(naive - (asLocal - naive)).toISOString();
};

const noticeKey = (context) => `staff-notice:${context.instituteId}:${context.memberId ?? ''}`;

const CAMERA_HELP = {
  NotAllowedError: 'Camera permission was refused. Allow camera access for this site and try again.',
  NotFoundError: 'No camera was found on this device.',
  NotReadableError: 'The camera is in use by another app. Close it and try again.',
};
const GPS_HELP = {
  1: 'Location permission was refused. Allow location access for this site and try again.',
  2: 'Your location is unavailable. Turn on location services and move to an open area.',
  3: 'Getting your location took too long. Try again.',
};

/** Live camera + GPS capture, then the challenge and the multipart submit. */
function Punch({ client, action, settings, close, onDone }) {
  const video = useRef(null);
  const [stream, setStream] = useState(null);
  const [fix, setFix] = useState(null);
  const [photo, setPhoto] = useState(null);
  // The first camera frame can be black; enable capture only once the preview is really playing.
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = null;
    let watch = null;
    let cancelled = false;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('This page must be opened over HTTPS to use the camera.');
      return undefined;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 } }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        live = s;
        setStream(s);
      })
      .catch((e) => setError(CAMERA_HELP[e.name] ?? 'The camera could not be opened.'));
    if (navigator.geolocation) {
      watch = navigator.geolocation.watchPosition(
        (p) =>
          setFix({
            latitude: p.coords.latitude,
            longitude: p.coords.longitude,
            accuracyM: Math.round(p.coords.accuracy * 10) / 10,
            at: p.timestamp,
          }),
        (e) => setError(GPS_HELP[e.code] ?? 'Your location could not be read.'),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
      );
    } else setError('This browser cannot read your location.');
    return () => {
      cancelled = true;
      live?.getTracks().forEach((t) => t.stop());
      if (watch !== null) navigator.geolocation.clearWatch(watch);
    };
  }, []);

  useEffect(() => {
    if (video.current && stream) video.current.srcObject = stream;
  }, [stream, photo]);

  function capture() {
    const v = video.current;
    if (!v || v.videoWidth < 120) {
      setError('The camera is not ready yet. Wait a moment and try again.');
      return;
    }
    setError('');
    const scale = Math.min(1, 720 / v.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => blob && setPhoto({ blob, url: URL.createObjectURL(blob) }), 'image/jpeg', 0.85);
  }

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const { data: ch } = await client.call('/staff-attendance/challenge', {
        method: 'POST',
        body: { action: action === 'check-in' ? 'CHECK_IN' : 'CHECK_OUT' },
      });
      const form = new FormData();
      form.append('challengeId', ch.challengeId);
      form.append('nonce', ch.nonce);
      form.append('latitude', String(fix.latitude));
      form.append('longitude', String(fix.longitude));
      form.append('accuracyM', String(fix.accuracyM));
      form.append('privacyNoticeVersion', String(settings.privacyNoticeVersion));
      form.append('capturedAt', new Date().toISOString());
      form.append('photo', photo.blob, 'selfie.jpg');
      const { data } = await client.call(`/staff-attendance/${action}`, { method: 'POST', body: form });
      onDone(data);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }

  const accuracyOk = fix && fix.accuracyM <= settings.maxGpsAccuracyMeters;
  return (
    <div
      className="punch"
      role="dialog"
      aria-modal="true"
      aria-label={action === 'check-in' ? 'Check in' : 'Check out'}
    >
      <header>
        <h2>{action === 'check-in' ? 'Check in' : 'Check out'}</h2>
        <button type="button" aria-label="Close" disabled={busy} onClick={close}>
          ×
        </button>
      </header>
      <div className="camera">
        {photo ? (
          <img src={photo.url} alt="Your photo" />
        ) : (
          <video
            ref={video}
            autoPlay
            playsInline
            muted
            aria-label="Camera preview"
            onPlaying={() => setTimeout(() => setPlaying(true), 300)}
          />
        )}
      </div>
      <p className={'gps ' + (fix ? (accuracyOk ? 'good' : 'weak') : '')} role="status">
        {fix
          ? `Location found · accurate to ${Math.round(fix.accuracyM)} m${accuracyOk ? '' : ` (need ${settings.maxGpsAccuracyMeters} m or better — move to an open area)`}`
          : 'Finding your location…'}
      </p>
      <ErrorLine error={error} />
      <div className="punch-actions">
        {photo ? (
          <>
            <button
              disabled={busy}
              onClick={() => {
                setPlaying(false);
                setPhoto(null);
              }}
            >
              Retake
            </button>
            <button className="primary" disabled={busy || !fix} onClick={submit}>
              {busy ? 'Sending…' : action === 'check-in' ? 'Confirm check-in' : 'Confirm check-out'}
            </button>
          </>
        ) : (
          <button className="primary" disabled={!stream || !playing} onClick={capture}>
            Take photo
          </button>
        )}
      </div>
      <p className="help">Your photo and location are sent once, for this attendance record only.</p>
    </div>
  );
}

function PrivacyNotice({ settings, onAccept }) {
  const [checked, setChecked] = useState(false);
  return (
    <section className="card notice-card">
      <h2>Before you check in</h2>
      <p className="privacy-text">{settings.privacyNoticeText}</p>
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I have read this
        notice and agree to share my location and a live photo when I check in and out.
      </label>
      <button className="primary" disabled={!checked} onClick={onAccept}>
        Continue
      </button>
    </section>
  );
}

function CorrectionModal({ client, settings, close, onDone }) {
  const fields = [
    { name: 'attendanceDate', label: 'Date', type: 'date', max: todayInIndia() },
    { name: 'checkIn', label: 'Check-in time', type: 'time' },
    { name: 'checkOut', label: 'Check-out time', type: 'time', optional: true },
    { name: 'reason', label: 'Reason', type: 'textarea', max: 1000 },
  ];
  return (
    <FormModal
      title="Request a correction"
      description="Your manager reviews every request. Times are in your institute's local time."
      fields={fields}
      initial={{ attendanceDate: todayInIndia() }}
      submitLabel="Send request"
      close={close}
      onSubmit={async ({ attendanceDate, checkIn, checkOut, reason }) => {
        await client.call('/staff-attendance/corrections', {
          method: 'POST',
          body: {
            attendanceDate,
            requestedCheckInAt: zonedIso(attendanceDate, checkIn, settings.timezone),
            ...(checkOut && { requestedCheckOutAt: zonedIso(attendanceDate, checkOut, settings.timezone) }),
            reason,
          },
        });
        onDone();
      }}
    />
  );
}

export function StaffCheckInPage({ client, context }) {
  const [revision, setRevision] = useState(0);
  const [action, setAction] = useState(null);
  const [correcting, setCorrecting] = useState(false);
  const [notice, setNotice] = useState('');
  const [accepted, setAccepted] = useState(() => Number(localStorage.getItem(noticeKey(context)) || 0));
  const [page, setPage] = useState(1);
  const today = useResource(client, '/staff-attendance/me/today', revision);
  const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const history = useResource(client, `/staff-attendance/me?from=${from}&to=${todayInIndia()}`, revision);
  const corrections = useResource(client, `/staff-attendance/corrections?mine=true&page=${page}`, revision);
  const refresh = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };

  return (
    <div className="checkin-page">
      <header className="page-head">
        <div>
          <h1>Check in</h1>
          <p>Mark your attendance with your location and a live photo.</p>
        </div>
        <button onClick={() => setCorrecting(true)} disabled={!today?.payload}>
          Request correction
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={today} what="today">
        {(t) => {
          const s = t.settings;
          if (!s.configured) return <p className="empty">Your institute has not set the attendance location yet.</p>;
          if (accepted !== s.privacyNoticeVersion)
            return (
              <PrivacyNotice
                settings={s}
                onAccept={() => {
                  localStorage.setItem(noticeKey(context), String(s.privacyNoticeVersion));
                  setAccepted(s.privacyNoticeVersion);
                }}
              />
            );
          const done = t.records.some((r) => r.checkOutAt) && !t.open && !s.allowMultipleShifts;
          return (
            <section className="card today-card">
              <p className="today-date">{formatDate(t.today)}</p>
              {t.open ? (
                <p>
                  Checked in at <strong>{timeOf(t.open.checkInAt, s.timezone)}</strong> <Badge value={t.open.status} />
                </p>
              ) : done ? (
                <p>You have checked out for today.</p>
              ) : (
                <p>
                  Check-in is open {s.checkInWindowStart}–{s.checkInWindowEnd}. Work starts at {s.workingStartTime}.
                </p>
              )}
              {!done && (
                <button className="primary big" onClick={() => setAction(t.open ? 'check-out' : 'check-in')}>
                  {t.open ? 'Check out' : 'Check in'}
                </button>
              )}
              {action && (
                <Punch
                  client={client}
                  action={action}
                  settings={s}
                  close={() => setAction(null)}
                  onDone={(record) => {
                    setAction(null);
                    refresh(
                      action === 'check-in'
                        ? `Checked in at ${timeOf(record.checkInAt, s.timezone)}.`
                        : `Checked out at ${timeOf(record.checkOutAt, s.timezone)} · worked ${minutesText(record.workedMinutes)}.`,
                    );
                  }}
                />
              )}
              {correcting && (
                <CorrectionModal
                  client={client}
                  settings={s}
                  close={() => setCorrecting(false)}
                  onDone={() => {
                    setCorrecting(false);
                    refresh('Correction requested. You will see the decision below.');
                  }}
                />
              )}
            </section>
          );
        }}
      </Loaded>

      <h2 className="section-title">Last 30 days</h2>
      <Loaded resource={history} what="your attendance">
        {(rows) => (
          <Table
            columns={[
              { key: 'attendanceDate', title: 'Date', render: cell.date },
              { key: 'checkInAt', title: 'In', render: (v) => timeOf(v) },
              { key: 'checkOutAt', title: 'Out', render: (v) => timeOf(v) },
              { key: 'workedMinutes', title: 'Worked', render: minutesText },
              { key: 'status', title: 'Status', render: cell.status },
              { key: 'verificationStatus', title: 'Check', render: cell.status },
            ]}
            rows={rows}
            empty="No attendance in the last 30 days."
          />
        )}
      </Loaded>

      <h2 className="section-title">My correction requests</h2>
      <Loaded resource={corrections} what="your requests">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'attendanceDate', title: 'Date', render: cell.date },
                { key: 'requestedCheckInAt', title: 'In', render: (v) => timeOf(v) },
                { key: 'requestedCheckOutAt', title: 'Out', render: (v) => timeOf(v) },
                { key: 'status', title: 'Status', render: cell.status },
                { key: 'decisionReason', title: 'Note' },
              ]}
              rows={rows}
              empty="No correction requests."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
    </div>
  );
}
