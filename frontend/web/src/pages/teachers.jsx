import React, { useState } from 'react';

import { toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize, todayInIndia } from '../format.js';
import { TEACHER_GRANTABLE, isSchool } from '../permissions.js';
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

const GRANTABLE_OPTIONS = TEACHER_GRANTABLE.map(([value, label]) => ({ value, label }));
const STATUSES = ['ACTIVE', 'ON_LEAVE', 'INACTIVE'];

/** Departments and designations for pickers and the catalogue tab. */
function useStaffCatalog(client, revision = 0) {
  const departments = useResource(client, '/teachers/departments', revision);
  const designations = useResource(client, '/teachers/designations', revision);
  return {
    departments: departments?.payload?.data ?? [],
    designations: designations?.payload?.data ?? [],
    resources: { departments, designations },
  };
}

/** Department and designation pickers; a designation tied to a department is offered only with it. */
const placementFieldsFor = (catalog) => [
  {
    name: 'departmentId',
    label: 'Department',
    type: 'select',
    optional: true,
    placeholder: 'No department',
    options: toOptions(catalog.departments),
  },
  {
    name: 'designationId',
    label: 'Designation',
    type: 'select',
    optional: true,
    placeholder: 'No designation',
    resetOn: 'departmentId',
    options: [],
    optionsFor: (v) =>
      toOptions(catalog.designations.filter((d) => !d.departmentId || d.departmentId === v.departmentId)),
  },
];

function AddTeacher({ client, catalog, close, done }) {
  return (
    <FormModal
      title="Add teacher"
      description="New teachers get an email invitation to set their password. Teaching permissions can be changed later."
      fields={[
        { name: 'fullName', label: 'Full name', max: 150 },
        { name: 'email', label: 'Email', type: 'email', optional: true, max: 254, help: 'Needed for the invitation' },
        { name: 'phone', label: 'Mobile', type: 'tel', optional: true, pattern: '[6-9][0-9]{9}' },
        { name: 'qualification', label: 'Qualification', optional: true },
        { name: 'specialization', label: 'Specialisation', optional: true },
        { name: 'joiningDate', label: 'Joining date', type: 'date', optional: true },
        ...placementFieldsFor(catalog),
        {
          name: 'permissions',
          label: 'Extra permissions',
          type: 'checkboxes',
          optional: true,
          options: GRANTABLE_OPTIONS,
        },
      ]}
      initial={{ permissions: ['academic:view_assigned_classes', 'academic:mark_student_attendance'] }}
      submitLabel="Add teacher"
      close={close}
      onSubmit={async (payload) => {
        if (!payload.email && !payload.phone) throw new Error('Give the teacher an email or mobile number.');
        const { data } = await client.call('/teachers', { method: 'POST', body: { permissions: [], ...payload } });
        done(`${data.fullName} added as ${data.employeeCode}.`);
      }}
    />
  );
}

function Allocations({ client, context, teacher, refresh }) {
  const options = useAcademicOptions(client, context);
  const [adding, setAdding] = useState(false);
  const action = useAction(refresh);
  const school = isSchool(context);
  const groupOptions = school
    ? (options?.sections ?? []).map((s) => ({
        value: s.id,
        label: `${options.standards.find((st) => st.id === s.standardId)?.name ?? ''} – ${s.name}`,
      }))
    : (options?.batches ?? []).map((b) => ({
        value: b.id,
        label: `${options.courses.find((c) => c.id === b.courseId)?.name ?? ''} – ${b.name}`,
      }));
  return (
    <>
      <h4>Classes taught</h4>
      <Table
        columns={[
          { key: 'subjectName', title: 'Subject' },
          { key: 'groupName', title: school ? 'Class' : 'Batch' },
        ]}
        rows={teacher.allocations}
        empty="Not assigned to any class yet."
        actions={(row) => (
          <button
            className="danger"
            disabled={action.busy}
            onClick={() =>
              action.run(() => client.call(`/teachers/${teacher.id}/allocations/${row.id}`, { method: 'DELETE' }))
            }
          >
            Remove
          </button>
        )}
      />
      <ErrorLine error={action.error} />
      <button onClick={() => setAdding(true)} disabled={!options || !options.subjects.length || !groupOptions.length}>
        Assign class
      </button>
      {options && (!options.subjects.length || !groupOptions.length) && (
        <p className="help">
          Add at least one subject and one {school ? 'section' : 'batch'} under Classes before assigning a teacher.
        </p>
      )}
      {adding && (
        <FormModal
          title="Assign class"
          fields={[
            { name: 'subjectId', label: 'Subject', type: 'select', options: toOptions(options.subjects) },
            { name: 'groupId', label: school ? 'Class & section' : 'Batch', type: 'select', options: groupOptions },
          ]}
          close={() => setAdding(false)}
          onSubmit={async ({ subjectId, groupId }) => {
            await client.call(`/teachers/${teacher.id}/allocations`, {
              method: 'POST',
              body: { subjectId, ...(school ? { sectionId: groupId } : { batchId: groupId }) },
            });
            setAdding(false);
            refresh();
          }}
        />
      )}
    </>
  );
}

function Salaries({ client, teacher }) {
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const resource = useResource(client, `/teachers/${teacher.id}/salaries`, revision);
  return (
    <>
      <h4>Salary payments</h4>
      <Loaded resource={resource} what="salaries">
        {(rows) => (
          <Table
            columns={[
              { key: 'salaryMonth', title: 'Month' },
              { key: 'amountPaise', title: 'Amount', render: cell.paise },
              { key: 'paidOn', title: 'Paid on', render: cell.date },
              { key: 'note', title: 'Note' },
            ]}
            rows={rows}
            empty="No salary recorded."
          />
        )}
      </Loaded>
      <button onClick={() => setAdding(true)}>Record salary</button>
      {adding && (
        <FormModal
          title="Record salary payment"
          fields={[
            { name: 'salaryMonth', label: 'Month', type: 'month' },
            { name: 'amountPaise', label: 'Amount (₹)', type: 'rupees' },
            { name: 'paidOn', label: 'Paid on', type: 'date', optional: true, max: todayInIndia() },
            { name: 'note', label: 'Note', optional: true, max: 500 },
          ]}
          initial={{ salaryMonth: todayInIndia().slice(0, 7), paidOn: todayInIndia() }}
          close={() => setAdding(false)}
          onSubmit={async (payload) => {
            await client.call(`/teachers/${teacher.id}/salaries`, { method: 'POST', body: payload });
            setAdding(false);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

function TeacherDetail({ client, context, catalog, teacherId, close, changed }) {
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(null);
  const resource = useResource(client, `/teachers/${teacherId}`, revision);
  const refresh = () => {
    setEditing(null);
    setRevision((r) => r + 1);
    changed();
  };
  return (
    <Modal title="Teacher" close={close} wide>
      <Loaded resource={resource} what="teacher">
        {(t) => (
          <div className="detail">
            <h3>
              {t.fullName} <Badge value={t.status} />
            </h3>
            <Facts
              items={[
                ['Employee code', t.employeeCode],
                ['Email', t.email],
                ['Mobile', t.phone],
                ['Qualification', t.qualification],
                ['Specialisation', t.specialization],
                ['Department', t.departmentName ?? '—'],
                ['Designation', t.designationName ?? '—'],
                ['Joined', formatDate(t.joiningDate)],
                ['Sign-in access', humanize(t.memberStatus)],
                [
                  'Extra permissions',
                  t.customPermissions?.length
                    ? t.customPermissions.map((p) => TEACHER_GRANTABLE.find(([v]) => v === p)?.[1] ?? p).join(', ')
                    : 'None',
                ],
              ]}
            />
            <div className="actions">
              <button onClick={() => setEditing('details')}>Edit details</button>
              <button onClick={() => setEditing('permissions')}>Permissions</button>
            </div>
            <Allocations client={client} context={context} teacher={t} refresh={refresh} />
            <Salaries client={client} teacher={t} />
            {editing === 'details' && (
              <FormModal
                title={`Edit ${t.fullName}`}
                description="Setting a teacher inactive also blocks their sign-in for this institute."
                fields={[
                  { name: 'qualification', label: 'Qualification', optional: true },
                  { name: 'specialization', label: 'Specialisation', optional: true },
                  { name: 'joiningDate', label: 'Joining date', type: 'date', optional: true },
                  ...placementFieldsFor(catalog),
                  {
                    name: 'status',
                    label: 'Status',
                    type: 'select',
                    options: STATUSES.map((s) => ({ value: s, label: humanize(s) })),
                  },
                ]}
                initial={{
                  qualification: t.qualification ?? '',
                  specialization: t.specialization ?? '',
                  joiningDate: t.joiningDate ?? '',
                  departmentId: t.departmentId ?? '',
                  designationId: t.designationId ?? '',
                  status: t.status,
                }}
                close={() => setEditing(null)}
                onSubmit={async (payload) => {
                  const body = { version: t.version };
                  for (const key of [
                    'qualification',
                    'specialization',
                    'joiningDate',
                    'departmentId',
                    'designationId',
                    'status',
                  ]) {
                    const next = payload[key] ?? null;
                    if (next !== (t[key] ?? null)) body[key] = next;
                  }
                  if (Object.keys(body).length > 1) await client.call(`/teachers/${t.id}`, { method: 'PATCH', body });
                  refresh();
                }}
              />
            )}
            {editing === 'permissions' && (
              <FormModal
                title="Teaching permissions"
                description="Owner-only rights (teachers, billing, profile) can never be granted."
                fields={[
                  {
                    name: 'permissions',
                    label: 'Permissions',
                    type: 'checkboxes',
                    optional: true,
                    options: GRANTABLE_OPTIONS,
                  },
                ]}
                initial={{ permissions: t.customPermissions ?? [] }}
                close={() => setEditing(null)}
                onSubmit={async (payload) => {
                  await client.call(`/teachers/${t.id}/permissions`, {
                    method: 'PUT',
                    body: { permissions: payload.permissions ?? [] },
                  });
                  refresh();
                }}
              />
            )}
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

function Leaves({ client }) {
  const [status, setStatus] = useState('PENDING');
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [deciding, setDeciding] = useState(null);
  const resource = useResource(client, `/teachers/leaves?status=${status}&page=${page}`, revision);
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
      <Loaded resource={resource} what="leave requests">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'teacherName', title: 'Teacher' },
                { key: 'fromDate', title: 'From', render: cell.date },
                { key: 'toDate', title: 'To', render: cell.date },
                { key: 'reason', title: 'Reason' },
                { key: 'status', title: 'Status', render: cell.status },
                ...(status === 'PENDING' ? [] : [{ key: 'decisionNote', title: 'Note' }]),
              ]}
              rows={rows}
              actions={status === 'PENDING' && ((row) => <button onClick={() => setDeciding(row)}>Decide</button>)}
              empty="No leave requests."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {deciding && (
        <FormModal
          title={`Leave for ${deciding.teacherName}`}
          description={`${formatDate(deciding.fromDate)} to ${formatDate(deciding.toDate)}: ${deciding.reason}`}
          fields={[
            {
              name: 'status',
              label: 'Decision',
              type: 'select',
              options: [
                { value: 'APPROVED', label: 'Approve' },
                { value: 'REJECTED', label: 'Reject' },
              ],
            },
            { name: 'note', label: 'Note', type: 'textarea', optional: true },
          ]}
          close={() => setDeciding(null)}
          onSubmit={async (payload) => {
            await client.call(`/teachers/leaves/${deciding.id}/decision`, {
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

function CatalogTable({ client, kind, rows, catalog, changed }) {
  const [editing, setEditing] = useState(null);
  const action = useAction(changed);
  const singular = kind === 'departments' ? 'department' : 'designation';
  const fields =
    kind === 'departments'
      ? [
          { name: 'name', label: 'Name', max: 80 },
          { name: 'description', label: 'Description', type: 'textarea', optional: true, max: 300 },
        ]
      : [
          { name: 'name', label: 'Name', max: 80 },
          {
            name: 'departmentId',
            label: 'Department',
            type: 'select',
            optional: true,
            placeholder: 'Any department',
            options: toOptions(catalog.departments),
          },
        ];
  return (
    <>
      <Table
        columns={[
          { key: 'name', title: 'Name' },
          kind === 'departments'
            ? { key: 'description', title: 'Description', render: (v) => v || '—' }
            : { key: 'departmentName', title: 'Department', render: (v) => v ?? 'Any' },
          { key: 'teacherCount', title: 'Teachers' },
        ]}
        rows={rows}
        empty={`No ${kind} yet.`}
        actions={(row) => (
          <>
            <button onClick={() => setEditing(row)}>Edit</button>
            <button
              className="danger"
              disabled={action.busy}
              onClick={() =>
                window.confirm(`Remove the ${singular} "${row.name}"?`) &&
                action.run(
                  () =>
                    client.call(`/teachers/${kind}/${row.id}`, { method: 'DELETE', body: { version: row.version } }),
                  `Removed ${row.name}.`,
                )
              }
            >
              Remove
            </button>
          </>
        )}
      />
      <ErrorLine error={action.error} />
      <button onClick={() => setEditing({})}>Add {singular}</button>
      {editing && (
        <FormModal
          title={editing.id ? `Edit ${editing.name}` : `Add ${singular}`}
          fields={fields}
          initial={
            editing.id
              ? { name: editing.name, description: editing.description ?? '', departmentId: editing.departmentId ?? '' }
              : {}
          }
          close={() => setEditing(null)}
          onSubmit={async (payload) => {
            if (editing.id) {
              const body = { version: editing.version, name: payload.name };
              if (kind === 'departments') body.description = payload.description ?? '';
              else body.departmentId = payload.departmentId ?? null;
              await client.call(`/teachers/${kind}/${editing.id}`, { method: 'PATCH', body });
            } else {
              await client.call(`/teachers/${kind}`, { method: 'POST', body: payload });
            }
            setEditing(null);
            changed(editing.id ? 'Saved.' : `Added ${payload.name}.`);
          }}
        />
      )}
    </>
  );
}

function Catalogs({ client, catalog, changed }) {
  const { departments, designations } = catalog.resources;
  return (
    <div className="catalogs">
      <section>
        <h3>Departments</h3>
        <Loaded resource={departments} what="departments">
          {(rows) => (
            <CatalogTable client={client} kind="departments" rows={rows} catalog={catalog} changed={changed} />
          )}
        </Loaded>
      </section>
      <section>
        <h3>Designations</h3>
        <p className="help">A designation tied to a department can only be given with that department.</p>
        <Loaded resource={designations} what="designations">
          {(rows) => (
            <CatalogTable client={client} kind="designations" rows={rows} catalog={catalog} changed={changed} />
          )}
        </Loaded>
      </section>
    </div>
  );
}

export function TeachersPage({ client, context }) {
  const [tab, setTab] = useState('staff');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const catalog = useStaffCatalog(client, catalogRevision);
  const query = new URLSearchParams({ page, limit: 20, sortBy: 'fullName', sortOrder: 'asc' });
  if (search.trim()) query.set('search', search.trim());
  if (departmentId) query.set('departmentId', departmentId);
  const resource = useResource(client, tab === 'staff' ? `/teachers?${query}` : null, revision);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Teachers</h1>
          <p>Staff, departments, class assignments, permissions and leave.</p>
        </div>
        <button className="primary" onClick={() => setDialog({ kind: 'add' })}>
          Add teacher
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Tabs
        tabs={[
          ['staff', 'Staff'],
          ['catalog', 'Departments & designations'],
          ['leaves', 'Leave requests'],
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'leaves' && <Leaves client={client} />}
      {tab === 'catalog' && (
        <Catalogs
          client={client}
          catalog={catalog}
          changed={(message) => {
            if (message) setNotice(message);
            setCatalogRevision((r) => r + 1);
            setRevision((r) => r + 1);
          }}
        />
      )}
      {tab === 'staff' && (
        <>
          <div className="filters">
            <input
              type="search"
              aria-label="Search teachers"
              placeholder="Search by name or employee code"
              maxLength={100}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <select
              aria-label="Filter by department"
              value={departmentId}
              onChange={(e) => {
                setDepartmentId(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All departments</option>
              {catalog.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <Loaded resource={resource} what="teachers">
            {(rows, meta) => (
              <>
                <Table
                  columns={[
                    { key: 'employeeCode', title: 'Code' },
                    { key: 'fullName', title: 'Name' },
                    { key: 'email', title: 'Email' },
                    { key: 'departmentName', title: 'Department', render: (v) => v ?? '—' },
                    { key: 'designationName', title: 'Designation', render: (v) => v ?? '—' },
                    { key: 'status', title: 'Status', render: cell.status },
                  ]}
                  rows={rows}
                  actions={(row) => <button onClick={() => setDialog({ kind: 'detail', id: row.id })}>Open</button>}
                  empty="No teachers yet."
                />
                <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
              </>
            )}
          </Loaded>
        </>
      )}
      {dialog?.kind === 'add' && (
        <AddTeacher
          client={client}
          catalog={catalog}
          close={() => setDialog(null)}
          done={(message) => {
            setDialog(null);
            setNotice(message);
            setRevision((r) => r + 1);
          }}
        />
      )}
      {dialog?.kind === 'detail' && (
        <TeacherDetail
          client={client}
          context={context}
          catalog={catalog}
          teacherId={dialog.id}
          close={() => setDialog(null)}
          changed={() => setRevision((r) => r + 1)}
        />
      )}
    </>
  );
}
