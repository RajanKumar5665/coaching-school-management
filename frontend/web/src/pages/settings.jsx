import React from 'react';

import { formatCount, formatDate, humanize } from '../format.js';
import { P, can } from '../permissions.js';
import { Badge, Facts, Loaded, useResource } from '../ui.jsx';

const MODULE_LABELS = {
  academics: 'Classes & batches',
  teachers: 'Teachers',
  students: 'Students',
  admissions: 'Admissions',
  student_attendance: 'Student attendance',
  fees: 'Fees',
};

function Profile({ client }) {
  const resource = useResource(client, '/profile');
  return (
    <section className="panel">
      <h2>Institute profile</h2>
      <Loaded resource={resource} what="profile">
        {(p) => (
          <Facts
            items={[
              ['Name', p.name],
              ['Code', p.code],
              ['Type', humanize(p.instituteType ?? p.type)],
              ['Email', p.email],
              ['Phone', p.phone],
              ['Address', p.address],
              ['Status', <Badge key="s" value={p.status} />],
              ['Database', humanize(p.databaseMode)],
            ]}
          />
        )}
      </Loaded>
    </section>
  );
}

function Usage({ client }) {
  const resource = useResource(client, '/billing/usage');
  const limit = (l) => (l == null ? 'unlimited' : formatCount(l));
  return (
    <section className="panel">
      <h2>Plan & usage</h2>
      <Loaded resource={resource} what="plan usage">
        {(u) =>
          u ? (
            <Facts
              items={[
                ['Plan', u.planCode],
                ['Subscription', <Badge key="s" value={u.status} />],
                ['Renews / ends', formatDate(u.endsAt)],
                ['Students', `${formatCount(u.students.used)} of ${limit(u.students.limit)}`],
                ['Teachers', `${formatCount(u.teachers.used)} of ${limit(u.teachers.limit)}`],
              ]}
            />
          ) : (
            <p className="empty">No subscription on record. Contact support.</p>
          )
        }
      </Loaded>
    </section>
  );
}

function RegistrationQr({ client }) {
  const resource = useResource(client, '/registration-qr');
  return (
    <section className="panel">
      <h2>Student registration QR</h2>
      <Loaded resource={resource} what="QR code">
        {(qr) => (
          <div className="qr">
            <img src={qr.qrDataUrl} alt={`Registration QR for ${qr.instituteCode}`} width="200" height="200" />
            <div>
              <p>Print this code at your front desk. Families scan it to send an admission enquiry.</p>
              <p className="help">
                Version {qr.qrVersion}. Ask support to rotate it if it has been misused; old codes stop working.
              </p>
              <a className="button" href={qr.qrDataUrl} download={`${qr.instituteCode}-registration-qr.png`}>
                Download PNG
              </a>
            </div>
          </div>
        )}
      </Loaded>
    </section>
  );
}

export function SettingsPage({ client, context }) {
  return (
    <>
      <header className="page-head">
        <h1>Settings</h1>
      </header>
      <div className="grid-2">
        <Profile client={client} />
        <section className="panel">
          <h2>Modules</h2>
          <Facts
            items={Object.entries(MODULE_LABELS).map(([key, label]) => [
              label,
              <Badge key={key} value={context.modules?.[key] ?? 'DISABLED'} />,
            ])}
          />
          <p className="help">Modules are switched on by Northstar support as part of your plan.</p>
        </section>
        {can(context, P.MANAGE_BILLING) && <Usage client={client} />}
        {can(context, P.MANAGE_PROFILE) && <RegistrationQr client={client} />}
      </div>
    </>
  );
}
