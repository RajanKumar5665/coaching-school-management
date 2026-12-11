import React, { useState } from 'react';

import { placementFields, placementLabel, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize, todayInIndia } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import { siteUrl } from '../site-address.js';
import {
  Badge,
  ErrorLine,
  Facts,
  FormModal,
  Loaded,
  Modal,
  Pager,
  StepFormModal,
  InviteLink,
  Table,
  cell,
  useAction,
  useResource,
} from '../ui.jsx';
import { GroupIdCards, ImportStudents, StudentFiles } from './student-files.jsx';

const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'].map((g) => ({ value: g, label: humanize(g) }));
const RELATIONS = ['FATHER', 'MOTHER', 'GUARDIAN', 'OTHER'].map((r) => ({ value: r, label: humanize(r) }));
const STATUSES = ['ACTIVE', 'TRANSFERRED', 'WITHDRAWN', 'ALUMNI'];
const MOBILE = { pattern: '[6-9][0-9]{9}', help: '10-digit Indian mobile number' };

const profileFields = [
  { name: 'fullName', label: 'Full name', max: 150 },
  { name: 'gender', label: 'Gender', type: 'select', optional: true, options: GENDERS },
  { name: 'dateOfBirth', label: 'Date of birth', type: 'date', optional: true },
  { name: 'admissionDate', label: 'Admission date', type: 'date', optional: true },
  { name: 'phone', label: 'Student mobile', type: 'tel', optional: true, ...MOBILE },
  { name: 'email', label: 'Student email', type: 'email', optional: true, max: 254 },
  { name: 'address', label: 'Address', type: 'textarea', optional: true, max: 500 },
];

const parentFields = [
  { name: 'parentName', label: 'Parent / guardian name', optional: true, max: 150 },
  {
    name: 'parentRelation',
    label: 'Relation',
    type: 'select',
    optional: true,
    options: RELATIONS,
    visible: (v) => Boolean(v.parentName),
  },
  {
    name: 'parentPhone',
    label: 'Parent mobile',
    type: 'tel',
    optional: true,
    ...MOBILE,
    visible: (v) => Boolean(v.parentName),
  },
  { name: 'parentEmail', label: 'Parent email', type: 'email', optional: true, visible: (v) => Boolean(v.parentName) },
];

/**
 * Student app access in one place: give a sign-in (if needed) and get the invitation link to share.
 * The student opens the link, sets a password and lands on /<web-address>/student.
 */
function StudentAccess({ client, context, student, changed }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState(null);
  const [activated, setActivated] = useState(false);
  const appUrl = siteUrl(context.webAddress, '/student');
  async function invite() {
    setBusy(true);
    setError('');
    try {
      if (!student.userId) {
        await client.call(`/students/${student.id}/sign-in`, { method: 'POST' });
        changed?.();
      }
      const { data } = await client.call(`/students/${student.id}/sign-in/link`, { method: 'POST' });
      setLink(data);
    } catch (failure) {
      if (failure.code === 'INVALID_STATE_TRANSITION' && student.userId) setActivated(true);
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  if (student.status !== 'ACTIVE') return null;
  return (
    <section className="access-card">
      <div className="access-head">
        <span className="access-icon" aria-hidden="true">
          📱
        </span>
        <div>
          <strong>Student app</strong>
          <small>
            {!student.email
              ? 'Add the student’s email to give app access.'
              : activated
                ? 'Already activated. The student signs in with their email and password.'
                : student.userId
                  ? 'Invited. Share a fresh link if the student lost theirs.'
                  : 'Homework, tests, results, timetable and fees on the phone.'}
          </small>
        </div>
        {student.email && !activated && !link && (
          <button className="primary" disabled={busy} onClick={invite}>
            {busy ? 'Creating…' : student.userId ? 'New invitation link' : 'Invite to student app'}
          </button>
        )}
      </div>
      {link && <InviteLink link={link} who={context.instituteName} />}
      <p className="access-url">
        Student app: <a href={appUrl}>{appUrl}</a>
      </p>
      <ErrorLine error={error} />
    </section>
  );
}

/** Guided admission of one student: details, class, contact and parent, then a review. */
function AddStudent({ client, context, options, close, done, openStudent }) {
  const school = isSchool(context);
  const steps = [
    {
      title: 'Student',
      intro: 'The student code (STU-…) is given automatically.',
      fields: profileFields.filter((f) => ['fullName', 'gender', 'dateOfBirth', 'admissionDate'].includes(f.name)),
    },
    {
      title: school ? 'Class' : 'Course',
      intro: school
        ? 'Place the student in a class and section. You can also do this later.'
        : 'Place the student in a course and batch. You can also do this later.',
      fields: placementFields(context, options),
    },
    {
      title: 'Contact',
      intro: 'An email lets the student use the student app (homework, tests, results, fees).',
      fields: [...profileFields.filter((f) => ['phone', 'email', 'address'].includes(f.name)), ...parentFields],
    },
  ];
  return (
    <StepFormModal
      title="Add a student"
      steps={steps}
      initial={{ admissionDate: todayInIndia() }}
      submitLabel="Add student"
      close={close}
      onSubmit={async (payload) => {
        const { parentName, parentRelation, parentPhone, parentEmail, ...student } = payload;
        if (parentName) {
          if (!parentRelation) throw new Error('Choose how the parent is related to the student.');
          if (!parentPhone && !parentEmail) throw new Error('Give the parent a mobile number or email.');
          student.parents = [
            { fullName: parentName, relation: parentRelation, phone: parentPhone, email: parentEmail, isPrimary: true },
          ];
        }
        const { data } = await client.call('/students', { method: 'POST', body: student });
        done(`${data.fullName} added as ${data.studentCode}.`, true);
        return data;
      }}
      success={(student, again) => (
        <div className="editor wizard-done">
          <div className="wizard-success">
            <span aria-hidden="true">✓</span>
            <div>
              <strong>{student.fullName}</strong>
              <small>
                Admitted as <code>{student.studentCode}</code>
              </small>
            </div>
          </div>
          <p className="next-hint">Next: invite the student to the student app, or add the next student.</p>
          <StudentAccess client={client} context={context} student={student} />
          <footer>
            <button onClick={() => openStudent(student.id)}>Open record</button>
            <button onClick={again}>Add another</button>
            <button className="primary" onClick={close}>
              Done
            </button>
          </footer>
        </div>
      )}
    />
  );
}

function EditStudent({ client, context, options, student, close, done }) {
  const fields = [...profileFields, ...placementFields(context, options)];
  const initial = Object.fromEntries(fields.map((f) => [f.name, student[f.name] ?? '']));
  return (
    <FormModal
      title={`Edit ${student.fullName}`}
      fields={fields}
      initial={initial}
      close={close}
      onSubmit={async (payload) => {
        // Send only what changed; cleared placement fields become null so the student can be un-placed.
        const body = { version: student.version };
        for (const f of fields) {
          const next = payload[f.name] ?? null;
          if (next !== (student[f.name] ?? null)) body[f.name] = next;
        }
        if (Object.keys(body).length === 1) return close();
        await client.call(`/students/${student.id}`, { method: 'PATCH', body });
        done('Student updated.');
      }}
    />
  );
}

function ChangeStatus({ client, student, close, done }) {
  return (
    <FormModal
      title={`Change status of ${student.fullName}`}
      fields={[
        {
          name: 'status',
          label: 'New status',
          type: 'select',
          options: STATUSES.filter((s) => s !== student.status).map((s) => ({ value: s, label: humanize(s) })),
        },
        {
          name: 'reason',
          label: 'Reason',
          type: 'textarea',
          max: 500,
          visible: (v) => v.status && v.status !== 'ACTIVE',
        },
      ]}
      close={close}
      onSubmit={async (payload) => {
        await client.call(`/students/${student.id}/status`, {
          method: 'POST',
          body: { ...payload, version: student.version },
        });
        done('Status changed.');
      }}
    />
  );
}

/** Coaching: batches besides the main one. Enrolled students appear in those batches' rosters and homework. */
function ExtraBatches({ client, options, student, manage, changed }) {
  const [adding, setAdding] = useState(false);
  const action = useAction(changed);
  const taken = new Set([student.batchId, ...student.batchEnrollments.filter((e) => !e.endedOn).map((e) => e.batchId)]);
  const batchOptions = (options?.batches ?? [])
    .filter((b) => !taken.has(b.id))
    .map((b) => ({
      value: b.id,
      label: `${options.courses.find((c) => c.id === b.courseId)?.name ?? ''} – ${b.name}`,
    }));
  return (
    <>
      <h4>Other batches</h4>
      <Table
        columns={[
          { key: 'batchName', title: 'Batch', render: (v, row) => `${row.courseName} – ${v}` },
          { key: 'enrolledOn', title: 'From', render: cell.date },
          { key: 'endedOn', title: 'Until', render: (v) => (v ? formatDate(v) : 'Current') },
        ]}
        rows={student.batchEnrollments}
        empty="Only the main batch."
        actions={
          manage &&
          ((row) =>
            !row.endedOn && (
              <button
                className="danger"
                disabled={action.busy}
                onClick={() =>
                  window.confirm(`End ${student.fullName}'s enrollment in ${row.batchName} today?`) &&
                  action.run(
                    () =>
                      client.call(`/students/${student.id}/batches/${row.id}/end`, {
                        method: 'POST',
                        body: { version: row.version },
                      }),
                    `Enrollment in ${row.batchName} ended.`,
                  )
                }
              >
                End
              </button>
            ))
        }
      />
      <ErrorLine error={action.error} />
      {manage && student.status === 'ACTIVE' && (
        <button onClick={() => setAdding(true)} disabled={!batchOptions.length}>
          Enroll in another batch
        </button>
      )}
      {adding && (
        <FormModal
          title={`Enroll ${student.fullName}`}
          description="The student joins this batch's attendance and homework; the main batch and roll number stay as they are."
          fields={[
            { name: 'batchId', label: 'Batch', type: 'select', options: batchOptions },
            { name: 'enrolledOn', label: 'From', type: 'date', max: todayInIndia() },
          ]}
          initial={{ enrolledOn: todayInIndia() }}
          submitLabel="Enroll"
          close={() => setAdding(false)}
          onSubmit={async (payload) => {
            await client.call(`/students/${student.id}/batches`, { method: 'POST', body: payload });
            setAdding(false);
            changed('Enrolled in the batch.');
          }}
        />
      )}
    </>
  );
}

function StudentDetail({ client, context, options, studentId, close, done }) {
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(null);
  const resource = useResource(client, `/students/${studentId}`, revision);
  const manage = can(context, P.MANAGE_STUDENTS);
  const after = (message) => {
    setEditing(null);
    setRevision((r) => r + 1);
    done(message);
  };
  const signIn = useAction(after);
  return (
    <Modal title="Student" close={close} wide>
      <Loaded resource={resource} what="student">
        {(s) => (
          <div className="detail">
            <h3>
              {s.fullName} <Badge value={s.status} />
            </h3>
            <Facts
              items={[
                ['Student code', s.studentCode],
                ['Class', placementLabel(options, s)],
                ['Roll number', s.rollNumber],
                ['Gender', humanize(s.gender)],
                ['Date of birth', formatDate(s.dateOfBirth)],
                ['Admission date', formatDate(s.admissionDate)],
                ['Mobile', s.phone],
                ['Email', s.email],
                ['Address', s.address],
                ['Student sign-in', s.userId ? 'Given (online tests)' : 'Not given'],
                ...(s.statusReason ? [['Status reason', s.statusReason]] : []),
              ]}
            />
            <h4>Parents</h4>
            <Table
              columns={[
                { key: 'fullName', title: 'Name' },
                { key: 'relation', title: 'Relation', render: humanize },
                { key: 'phone', title: 'Mobile' },
                { key: 'email', title: 'Email' },
              ]}
              rows={s.parents}
              empty="No parent on record."
            />
            {(!isSchool(context) || s.batchEnrollments?.length > 0) && (
              <ExtraBatches client={client} options={options} student={s} manage={manage} changed={after} />
            )}
            {manage && <StudentAccess client={client} context={context} student={s} changed={after} />}
            <StudentFiles client={client} student={s} manage={manage} />
            {manage && (
              <div className="actions">
                <button onClick={() => setEditing('edit')}>Edit details</button>
                <button onClick={() => setEditing('status')}>Change status</button>
              </div>
            )}
            <ErrorLine error={signIn.error} />
            {editing === 'edit' && (
              <EditStudent
                client={client}
                context={context}
                options={options}
                student={s}
                close={() => setEditing(null)}
                done={after}
              />
            )}
            {editing === 'status' && (
              <ChangeStatus client={client} student={s} close={() => setEditing(null)} done={after} />
            )}
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

export function StudentsPage({ client, context }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const options = useAcademicOptions(client, context);
  const query = new URLSearchParams({ page, limit: 20, sortBy: 'fullName', sortOrder: 'asc' });
  if (search.trim()) query.set('search', search.trim());
  if (status) query.set('status', status);
  const resource = useResource(client, `/students?${query}`, revision);
  const done = (message, keepOpen) => {
    if (!keepOpen) setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Students</h1>
          <p>
            {can(context, P.MANAGE_STUDENTS)
              ? 'Every student in your institute.'
              : 'Students in the classes assigned to you.'}
          </p>
        </div>
        {can(context, P.MANAGE_STUDENTS) && (
          <div className="actions">
            <button onClick={() => setDialog({ kind: 'cards' })}>Print ID cards</button>
            <button onClick={() => setDialog({ kind: 'import' })}>Import students</button>
            <button className="primary" onClick={() => setDialog({ kind: 'add' })}>
              Add student
            </button>
          </div>
        )}
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <div className="filters">
        <input
          type="search"
          aria-label="Search students"
          placeholder="Search by name or code"
          maxLength={100}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {humanize(s)}
            </option>
          ))}
        </select>
      </div>
      <Loaded resource={resource} what="students">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'studentCode', title: 'Code' },
                { key: 'fullName', title: 'Name' },
                { key: 'class', title: 'Class', render: (_, row) => placementLabel(options, row) },
                { key: 'rollNumber', title: 'Roll no.' },
                { key: 'phone', title: 'Mobile' },
                { key: 'status', title: 'Status', render: cell.status },
              ]}
              rows={rows}
              actions={(row) => <button onClick={() => setDialog({ kind: 'detail', id: row.id })}>Open</button>}
              empty={search ? 'No student matches that search.' : 'No students yet.'}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'add' && (
        <AddStudent
          client={client}
          context={context}
          options={options}
          close={() => setDialog(null)}
          done={done}
          openStudent={(id) => setDialog({ kind: 'detail', id })}
        />
      )}
      {dialog?.kind === 'import' && (
        <ImportStudents
          client={client}
          context={context}
          close={() => setDialog(null)}
          done={(message) => {
            setNotice(message);
            setRevision((r) => r + 1);
          }}
        />
      )}
      {dialog?.kind === 'cards' && (
        <GroupIdCards client={client} context={context} options={options} close={() => setDialog(null)} />
      )}
      {dialog?.kind === 'detail' && (
        <StudentDetail
          client={client}
          context={context}
          options={options}
          studentId={dialog.id}
          close={() => setDialog(null)}
          done={(message) => {
            setNotice(message);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}
