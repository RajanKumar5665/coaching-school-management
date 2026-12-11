import React, { useState } from 'react';

import { groupOptions, groupQuery, useAcademicOptions } from '../academic-options.js';
import { P, can, isSchool } from '../permissions.js';
import { ErrorLine, FormModal, Loaded, Tabs, useAction, useResource } from '../ui.jsx';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Monday–Saturday always; Sunday only when something is scheduled on it. */
const visibleDays = (entries) =>
  DAYS.map((name, i) => [i + 1, name]).filter(([d]) => d < 7 || entries.some((e) => e.dayOfWeek === 7));

function Week({ entries, today, showGroup, actions }) {
  return (
    <div className="week">
      {visibleDays(entries).map(([day, name]) => {
        const periods = entries.filter((e) => e.dayOfWeek === day);
        return (
          <section key={day} className={'week-day' + (day === today ? ' today' : '')} aria-label={name}>
            <h3>
              {name}
              {day === today && <span className="tag required">Today</span>}
            </h3>
            {periods.length ? (
              <ul>
                {periods.map((p) => (
                  <li key={p.id} className="period">
                    <strong>
                      {p.startsAt}–{p.endsAt}
                    </strong>
                    <span>{p.subjectName}</span>
                    <small>
                      {[showGroup ? p.groupName : p.teacherName, p.room && `Room ${p.room}`]
                        .filter(Boolean)
                        .join(' · ') || 'No teacher yet'}
                    </small>
                    {actions?.(p)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">No periods</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function PeriodModal({ client, options, teachers, group, period, close, saved }) {
  const subjects = options.subjects.filter((s) =>
    group.sectionId
      ? !s.courseId && (!s.standardId || s.standardId === group.standardId)
      : !s.standardId && (!s.courseId || s.courseId === group.courseId),
  );
  const fields = [
    {
      name: 'dayOfWeek',
      label: 'Day',
      type: 'select',
      options: DAYS.map((d, i) => ({ value: String(i + 1), label: d })),
    },
    { name: 'startsAt', label: 'Starts at', type: 'time' },
    { name: 'endsAt', label: 'Ends at', type: 'time' },
    {
      name: 'subjectId',
      label: 'Subject',
      type: 'select',
      options: subjects.map((s) => ({ value: s.id, label: s.name })),
      placeholder: subjects.length ? 'Select subject' : 'Add subjects on Classes & batches first',
    },
    ...(teachers
      ? [
          {
            name: 'teacherId',
            label: 'Teacher',
            type: 'select',
            optional: true,
            placeholder: 'No teacher yet',
            options: teachers.filter((t) => t.status !== 'INACTIVE').map((t) => ({ value: t.id, label: t.fullName })),
            help: 'The teacher also gets this subject in this class.',
          },
        ]
      : []),
    { name: 'room', label: 'Room', optional: true, max: 40 },
  ];
  const initial = period
    ? {
        dayOfWeek: String(period.dayOfWeek),
        startsAt: period.startsAt,
        endsAt: period.endsAt,
        subjectId: period.subjectId,
        teacherId: period.teacherId ?? '',
        room: period.room ?? '',
      }
    : { dayOfWeek: '1' };
  return (
    <FormModal
      title={
        period
          ? `Edit ${period.subjectName}, ${DAYS[period.dayOfWeek - 1]} ${period.startsAt}`
          : `Add a period to ${group.label}`
      }
      fields={fields}
      initial={initial}
      close={close}
      submitLabel={period ? 'Save' : 'Add period'}
      onSubmit={async (_payload, v) => {
        const body = {
          dayOfWeek: Number(v.dayOfWeek),
          startsAt: v.startsAt.slice(0, 5),
          endsAt: v.endsAt.slice(0, 5),
          subjectId: v.subjectId,
          ...(teachers ? { teacherId: v.teacherId || (period ? null : undefined) } : {}),
          room: v.room?.trim() || (period ? null : undefined),
        };
        if (period) {
          await client.call(`/timetable/${period.id}`, { method: 'PATCH', body: { ...body, version: period.version } });
        } else {
          await client.call('/timetable', {
            method: 'POST',
            body: { ...(group.sectionId ? { sectionId: group.sectionId } : { batchId: group.batchId }), ...body },
          });
        }
        saved(period ? 'Period updated.' : 'Period added.');
      }}
    />
  );
}

function GroupTimetable({ client, context, options, groups }) {
  const manage = can(context, P.MANAGE_ACADEMICS);
  const [key, setKey] = useState(groups[0]?.key ?? '');
  const [revision, setRevision] = useState(0);
  const [modal, setModal] = useState(null);
  const [notice, setNotice] = useState('');
  const group = groups.find((g) => g.key === key);
  const resource = useResource(client, group ? `/timetable?${groupQuery(group)}` : null, revision);
  const teachers = useResource(client, manage && can(context, P.MANAGE_TEACHERS) ? '/teachers?limit=100' : null);
  const changed = (message) => {
    setModal(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const remove = useAction(changed);
  if (!groups.length) {
    return (
      <p className="empty">
        {isSchool(context) ? 'Add classes and sections first.' : 'Add courses and batches first.'}
      </p>
    );
  }
  return (
    <>
      <div className="toolbar">
        <label>
          {isSchool(context) ? 'Section' : 'Batch'}
          <select value={key} onChange={(e) => setKey(e.target.value)}>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        {manage && group && (
          <button className="primary" onClick={() => setModal({})}>
            Add period
          </button>
        )}
      </div>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <ErrorLine error={remove.error} />
      <Loaded resource={resource} what="the timetable">
        {({ entries }) => (
          <Week
            entries={entries}
            actions={
              manage &&
              ((p) => (
                <div className="actions">
                  <button onClick={() => setModal({ period: p })}>Edit</button>
                  <button
                    className="danger"
                    disabled={remove.busy}
                    onClick={() =>
                      window.confirm(`Remove ${p.subjectName} on ${DAYS[p.dayOfWeek - 1]} at ${p.startsAt}?`) &&
                      remove.run(
                        () => client.call(`/timetable/${p.id}`, { method: 'DELETE', body: { version: p.version } }),
                        'Period removed.',
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              ))
            }
          />
        )}
      </Loaded>
      {modal && group && (
        <PeriodModal
          client={client}
          context={context}
          options={options}
          teachers={teachers?.payload?.data ?? null}
          group={group}
          period={modal.period}
          close={() => setModal(null)}
          saved={changed}
        />
      )}
    </>
  );
}

function MyTimetable({ client }) {
  const resource = useResource(client, '/timetable/mine');
  return (
    <Loaded resource={resource} what="your timetable">
      {({ entries, today, teacherId }) =>
        teacherId ? (
          <Week entries={entries} today={today} showGroup />
        ) : (
          <p className="empty">Only teachers have a personal timetable.</p>
        )
      }
    </Loaded>
  );
}

/** Weekly timetable of a section (school) or schedule of a batch (coaching), and a teacher's own week. */
export function TimetablePage({ client, context }) {
  const options = useAcademicOptions(client, context);
  const manage = can(context, P.MANAGE_ACADEMICS);
  // Managers pick any class; other staff pick from the classes they may take attendance for.
  const scoped = useResource(
    client,
    !manage && can(context, P.MANAGE_STUDENTS, P.MARK_ATTENDANCE) ? '/attendance/groups' : null,
  );
  const teacherView = context.roleCode === 'TEACHER';
  const [tab, setTab] = useState(teacherView ? 'mine' : 'class');
  let groups = [];
  if (options) {
    const all = groupOptions(context, options);
    groups = manage
      ? all
      : all.filter((g) =>
          (scoped?.payload?.data ?? []).some((s) =>
            g.sectionId ? s.sectionId === g.sectionId : s.batchId === g.batchId,
          ),
        );
  }
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{isSchool(context) ? 'Timetable' : 'Batch schedules'}</h1>
          <p>Weekly periods with subject, teacher and room. Clashes are refused.</p>
        </div>
      </header>
      {teacherView && (
        <Tabs
          tabs={[
            ['mine', 'My timetable'],
            ['class', isSchool(context) ? 'Class timetable' : 'Batch schedule'],
          ]}
          active={tab}
          onChange={setTab}
        />
      )}
      {tab === 'mine' ? (
        <MyTimetable client={client} />
      ) : !options || (!manage && !scoped && can(context, P.MANAGE_STUDENTS, P.MARK_ATTENDANCE)) ? (
        <p className="empty">Loading…</p>
      ) : (
        <GroupTimetable key={groups.length} client={client} context={context} options={options} groups={groups} />
      )}
    </>
  );
}
