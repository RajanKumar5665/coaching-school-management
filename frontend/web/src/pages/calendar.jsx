import React, { useState } from 'react';

import { formatDate } from '../format.js';
import { P, can } from '../permissions.js';
import { ErrorLine, FormModal, Loaded, useAction, useResource } from '../ui.jsx';

// Kind is shown as an icon plus a label, never colour alone.
const KINDS = {
  HOLIDAY: ['☀', 'Holiday'],
  VACATION: ['✈', 'Vacation'],
  EXAM: ['✎', 'Exam'],
  EVENT: ['★', 'Event'],
  MEETING: ['☷', 'Meeting'],
  OTHER: ['•', 'Other'],
};
const monthTitle = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
const pad = (n) => String(n).padStart(2, '0');
const monthRange = (year, month) => {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return [`${year}-${pad(month + 1)}-01`, `${year}-${pad(month + 1)}-${pad(last)}`];
};
const span = (e) =>
  e.startsOn === e.endsOn ? formatDate(e.startsOn) : `${formatDate(e.startsOn)} – ${formatDate(e.endsOn)}`;

function EventModal({ client, context, event, close, saved }) {
  const allBranches = can(context, P.ACCESS_ALL_BRANCHES);
  const branchOptions = context.branches.map((b) => ({ value: b.id, label: b.name }));
  const fields = [
    { name: 'title', label: 'Title', max: 120 },
    {
      name: 'kind',
      label: 'Type',
      type: 'select',
      options: Object.entries(KINDS).map(([value, [, label]]) => ({ value, label })),
    },
    { name: 'startsOn', label: 'From', type: 'date' },
    { name: 'endsOn', label: 'To', type: 'date' },
    ...(context.branches.length > 1 || !allBranches
      ? [
          {
            name: 'branchId',
            label: 'Branch',
            type: 'select',
            optional: allBranches,
            placeholder: allBranches ? 'All branches' : 'Select branch',
            options: branchOptions,
          },
        ]
      : []),
    { name: 'description', label: 'Details', type: 'textarea', optional: true, max: 1000 },
  ];
  return (
    <FormModal
      title={event ? `Edit ${event.title}` : 'Add to the calendar'}
      description="Holidays and vacations stop attendance from being taken on those days."
      fields={fields}
      initial={
        event
          ? {
              title: event.title,
              kind: event.kind,
              startsOn: event.startsOn,
              endsOn: event.endsOn,
              branchId: event.branchId ?? '',
              description: event.description ?? '',
            }
          : { kind: 'HOLIDAY', branchId: allBranches ? '' : (context.selectedBranchId ?? '') }
      }
      close={close}
      onSubmit={async (_payload, v) => {
        const body = {
          title: v.title,
          kind: v.kind,
          startsOn: v.startsOn,
          endsOn: v.endsOn || v.startsOn,
          branchId: v.branchId || null,
          description: v.description || null,
        };
        if (event) {
          await client.call(`/calendar/${event.id}`, { method: 'PATCH', body: { ...body, version: event.version } });
        } else {
          await client.call('/calendar', { method: 'POST', body });
        }
        saved(event ? 'Event updated.' : 'Event added.');
      }}
    />
  );
}

/** Academic calendar: holidays, vacations, exams, events and meetings, month by month. */
export function CalendarPage({ client, context }) {
  const now = new Date();
  const [month, setMonth] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [revision, setRevision] = useState(0);
  const [modal, setModal] = useState(null);
  const [notice, setNotice] = useState('');
  const manage = can(context, P.MANAGE_ACADEMICS);
  const [from, to] = monthRange(month.year, month.month);
  const resource = useResource(client, `/calendar?from=${from}&to=${to}`, revision);
  const changed = (message) => {
    setModal(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const remove = useAction(changed);
  const shift = (delta) =>
    setMonth(({ year, month: m }) => {
      const d = new Date(year, m + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Academic calendar</h1>
          <p>Holidays, exams and events for your branches.</p>
        </div>
        {manage && (
          <button className="primary" onClick={() => setModal({})}>
            Add event
          </button>
        )}
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <ErrorLine error={remove.error} />
      <div className="toolbar month-nav">
        <button onClick={() => shift(-1)} aria-label="Previous month">
          ‹
        </button>
        <strong>{monthTitle.format(new Date(month.year, month.month, 1))}</strong>
        <button onClick={() => shift(1)} aria-label="Next month">
          ›
        </button>
      </div>
      <Loaded resource={resource} what="the calendar">
        {(events) =>
          events.length ? (
            <ul className="agenda">
              {events.map((e) => {
                const [icon, label] = KINDS[e.kind];
                return (
                  <li key={e.id} className={'agenda-item kind-' + e.kind.toLowerCase()}>
                    <span className="agenda-date">{span(e)}</span>
                    <div>
                      <strong>{e.title}</strong>
                      <span className="kind">
                        <span aria-hidden="true">{icon}</span> {label}
                      </span>
                      <small>{e.branchName ?? 'All branches'}</small>
                      {e.description && <p>{e.description}</p>}
                    </div>
                    {manage && (
                      <div className="actions">
                        <button onClick={() => setModal({ event: e })}>Edit</button>
                        <button
                          className="danger"
                          disabled={remove.busy}
                          onClick={() =>
                            window.confirm(`Remove ${e.title} from the calendar?`) &&
                            remove.run(
                              () =>
                                client.call(`/calendar/${e.id}`, { method: 'DELETE', body: { version: e.version } }),
                              'Event removed.',
                            )
                          }
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="empty">Nothing on the calendar this month.</p>
          )
        }
      </Loaded>
      {modal && (
        <EventModal
          client={client}
          context={context}
          event={modal.event}
          close={() => setModal(null)}
          saved={changed}
        />
      )}
    </>
  );
}
