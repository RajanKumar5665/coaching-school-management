import React, { useState } from 'react';

import { nameOf, toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import { ErrorLine, FormModal, Loaded, Table, Tabs, useAction, useResource } from '../ui.jsx';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const CODE = { pattern: '[A-Za-z0-9_-]{2,20}', help: '2–20 letters, digits, - or _' };

/** Per entity: tab title, table columns, and the create/edit form. `options` is the loaded academic structure. */
const ENTITIES = {
  sessions: {
    title: 'Sessions',
    singular: 'session',
    columns: () => [
      { key: 'name', title: 'Session' },
      { key: 'startsOn', title: 'Starts', render: formatDate },
      { key: 'endsOn', title: 'Ends', render: formatDate },
      { key: 'isCurrent', title: 'Current', render: (v) => (v ? 'Yes' : '') },
    ],
    fields: () => [
      { name: 'name', label: 'Name', placeholder: '2026-27', max: 60 },
      { name: 'startsOn', label: 'Starts on', type: 'date' },
      { name: 'endsOn', label: 'Ends on', type: 'date' },
      { name: 'isCurrent', label: 'This is the current session', type: 'checkbox', optional: true },
    ],
  },
  standards: {
    title: 'Classes',
    singular: 'class',
    columns: () => [
      { key: 'name', title: 'Class' },
      { key: 'displayOrder', title: 'Order' },
    ],
    fields: () => [
      { name: 'name', label: 'Class name', placeholder: 'Class 5', max: 60 },
      { name: 'displayOrder', label: 'Display order', type: 'number', optional: true, min: 0, max: 1000 },
    ],
  },
  sections: {
    title: 'Sections',
    singular: 'section',
    columns: (o) => [
      { key: 'standardId', title: 'Class', render: (v) => nameOf(o?.standards, v) ?? '—' },
      { key: 'name', title: 'Section' },
      { key: 'classTeacherId', title: 'Class teacher', render: (v) => teacherName(o?.teachers, v) },
      { key: 'capacity', title: 'Capacity' },
    ],
    fields: (o, editing) => [
      ...(editing ? [] : [{ name: 'standardId', label: 'Class', type: 'select', options: toOptions(o?.standards) }]),
      { name: 'name', label: 'Section name', placeholder: 'A', max: 30 },
      { name: 'capacity', label: 'Capacity', type: 'number', optional: true, min: 1, max: 500 },
      ...(o?.teachers
        ? [
            {
              name: 'classTeacherId',
              label: 'Class teacher',
              type: 'select',
              optional: true,
              placeholder: 'No class teacher',
              options: o.teachers
                .filter((t) => t.status !== 'INACTIVE')
                .map((t) => ({ value: t.id, label: t.fullName })),
              help: 'A teacher can be class teacher of one section. They see the whole section.',
            },
          ]
        : []),
    ],
  },
  courses: {
    title: 'Courses',
    singular: 'course',
    columns: () => [
      { key: 'name', title: 'Course' },
      { key: 'code', title: 'Code' },
      { key: 'durationMonths', title: 'Months' },
    ],
    fields: () => [
      { name: 'name', label: 'Course name', max: 120 },
      { name: 'code', label: 'Code', optional: true, ...CODE },
      { name: 'durationMonths', label: 'Duration (months)', type: 'number', optional: true, min: 1, max: 120 },
      { name: 'description', label: 'Description', type: 'textarea', optional: true, max: 2000 },
    ],
  },
  batches: {
    title: 'Batches',
    singular: 'batch',
    columns: (o) => [
      { key: 'courseId', title: 'Course', render: (v) => nameOf(o?.courses, v) ?? '—' },
      { key: 'name', title: 'Batch' },
      {
        key: 'time',
        title: 'Timing',
        render: (_, r) => (r.startTime ? `${r.startTime.slice(0, 5)}–${r.endTime.slice(0, 5)}` : '—'),
      },
      { key: 'daysOfWeek', title: 'Days', render: (v) => (v?.length ? v.map((d) => DAYS[d - 1]).join(' ') : '—') },
      { key: 'capacity', title: 'Capacity' },
    ],
    fields: (o, editing) => [
      ...(editing ? [] : [{ name: 'courseId', label: 'Course', type: 'select', options: toOptions(o?.courses) }]),
      { name: 'name', label: 'Batch name', placeholder: 'Morning', max: 60 },
      { name: 'startTime', label: 'Starts at', type: 'time', optional: true },
      { name: 'endTime', label: 'Ends at', type: 'time', optional: true },
      {
        name: 'daysOfWeek',
        label: 'Days',
        type: 'checkboxes',
        optional: true,
        options: DAYS.map((d, i) => ({ value: i + 1, label: d })),
      },
      { name: 'capacity', label: 'Capacity', type: 'number', optional: true, min: 1, max: 1000 },
    ],
  },
  subjects: {
    title: 'Subjects',
    singular: 'subject',
    columns: (o, school) => [
      { key: 'name', title: 'Subject' },
      { key: 'code', title: 'Code' },
      school
        ? { key: 'standardId', title: 'Class', render: (v) => nameOf(o?.standards, v) ?? 'All' }
        : { key: 'courseId', title: 'Course', render: (v) => nameOf(o?.courses, v) ?? 'All' },
    ],
    fields: (o, editing, school) => [
      { name: 'name', label: 'Subject name', max: 100 },
      { name: 'code', label: 'Code', optional: true, ...CODE },
      ...(editing
        ? []
        : [
            school
              ? {
                  name: 'standardId',
                  label: 'Class',
                  type: 'select',
                  optional: true,
                  options: toOptions(o?.standards),
                  placeholder: 'All classes',
                }
              : {
                  name: 'courseId',
                  label: 'Course',
                  type: 'select',
                  optional: true,
                  options: toOptions(o?.courses),
                  placeholder: 'All courses',
                },
          ]),
    ],
  },
};

const teacherName = (teachers, id) => (id ? (teachers?.find((t) => t.id === id)?.fullName ?? 'Assigned') : '—');

const normalise = (payload) => {
  const body = { ...payload };
  if (body.code) body.code = body.code.toUpperCase();
  if (body.startTime) body.startTime = body.startTime.slice(0, 5);
  if (body.endTime) body.endTime = body.endTime.slice(0, 5);
  return body;
};

export function AcademicsPage({ client, context }) {
  const school = isSchool(context);
  const tabs = school
    ? ['sessions', 'standards', 'sections', 'subjects']
    : ['sessions', 'courses', 'batches', 'subjects'];
  const [entity, setEntity] = useState(tabs[1]);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const academicOptions = useAcademicOptions(client, context, revision);
  const manage = can(context, P.MANAGE_ACADEMICS);
  // Class teachers are picked from the teacher list (needs teacher management).
  const teachers = useResource(
    client,
    school && can(context, P.MANAGE_TEACHERS) && context.modules?.teachers === 'ENABLED' ? '/teachers?limit=100' : null,
  );
  const options = academicOptions && { ...academicOptions, teachers: teachers?.payload?.data ?? null };
  const resource = useResource(client, `/academics/${entity}?limit=100&sortBy=name&sortOrder=asc`, revision);
  const refresh = () => {
    setDialog(null);
    setRevision((r) => r + 1);
  };
  const archive = useAction(refresh);
  const spec = ENTITIES[entity];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{school ? 'Classes & sections' : 'Courses & batches'}</h1>
          <p>The academic structure students, attendance and fees hang on.</p>
        </div>
        {manage && (
          <button className="primary" onClick={() => setDialog({ kind: 'create' })}>
            Add {spec.singular}
          </button>
        )}
      </header>
      <Tabs tabs={tabs.map((t) => [t, ENTITIES[t].title])} active={entity} onChange={setEntity} />
      <ErrorLine error={archive.error} />
      <Loaded resource={resource} what={spec.title.toLowerCase()}>
        {(rows) => (
          <Table
            columns={spec.columns(options, school)}
            rows={rows}
            empty={`No ${spec.title.toLowerCase()} yet.`}
            actions={
              manage &&
              ((row) => (
                <>
                  <button onClick={() => setDialog({ kind: 'edit', row })}>Edit</button>
                  <button
                    className="danger"
                    disabled={archive.busy}
                    onClick={() =>
                      window.confirm(`Archive ${row.name}? It will disappear from lists and pickers.`) &&
                      archive.run(() =>
                        client.call(`/academics/${entity}/${row.id}`, {
                          method: 'DELETE',
                          body: { version: row.version },
                        }),
                      )
                    }
                  >
                    Archive
                  </button>
                </>
              ))
            }
          />
        )}
      </Loaded>
      {dialog?.kind === 'create' && (
        <FormModal
          title={`Add ${spec.singular}`}
          fields={spec.fields(options, false, school)}
          close={() => setDialog(null)}
          onSubmit={async (payload) => {
            await client.call(`/academics/${entity}`, { method: 'POST', body: normalise(payload) });
            refresh();
          }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <FormModal
          title={`Edit ${dialog.row.name}`}
          fields={spec.fields(options, true, school)}
          initial={Object.fromEntries(
            spec
              .fields(options, true, school)
              .map((f) => [f.name, f.type === 'checkboxes' ? (dialog.row[f.name] ?? []) : (dialog.row[f.name] ?? '')]),
          )}
          close={() => setDialog(null)}
          onSubmit={async (payload) => {
            const fields = spec.fields(options, true, school);
            const body = { version: dialog.row.version };
            for (const f of fields) {
              const next = payload[f.name] ?? (f.type === 'checkbox' ? false : null);
              const before = dialog.row[f.name] ?? (f.type === 'checkbox' ? false : null);
              if (JSON.stringify(next) !== JSON.stringify(before)) body[f.name] = next;
            }
            if (Object.keys(body).length > 1) {
              await client.call(`/academics/${entity}/${dialog.row.id}`, { method: 'PATCH', body: normalise(body) });
            }
            refresh();
          }}
        />
      )}
    </>
  );
}
