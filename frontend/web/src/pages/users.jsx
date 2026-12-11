import React, { useState } from 'react';

import { humanize } from '../format.js';
import { FormModal, Loaded, Table, cell, useAction, useResource } from '../ui.jsx';

/** Roles created here; teachers are added from the Teachers page (they need a teacher profile). */
const STAFF_ROLES = [
  { value: 'PRINCIPAL', label: 'Principal — students, classes, teachers, admissions' },
  { value: 'BRANCH_ADMIN', label: 'Branch admin — as principal, plus fees' },
  { value: 'ACCOUNTANT', label: 'Accountant — fees, payments, financial reports' },
  { value: 'ADMISSION_STAFF', label: 'Admission staff — admission requests' },
];

const branchOptions = (context) =>
  context.branches.filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.id, label: b.name }));

const accessFields = (context) => [
  ...(context.allBranches
    ? [{ name: 'allBranches', label: 'Works in every branch (including branches added later)', type: 'checkbox' }]
    : []),
  {
    name: 'branchIds',
    label: 'Branches',
    type: 'checkboxes',
    options: branchOptions(context),
    // Checked in onSubmit (at least one branch unless every branch is chosen).
    visible: (values) => !values.allBranches,
  },
];

const branchNames = (context, ids) => {
  const names = ids.map((id) => context.branches.find((b) => b.id === id)?.name).filter(Boolean);
  const hidden = ids.length - names.length;
  return [...names, ...(hidden > 0 ? [`${hidden} other`] : [])].join(', ') || 'None';
};

/** Staff accounts and the branches each person works in. */
export function UsersPage({ client, context }) {
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/users', revision);
  const refresh = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const action = useAction(refresh);

  const requireBranch = (payload) => {
    if (!payload.allBranches && !(payload.branchIds ?? []).length) {
      throw new Error('Choose at least one branch, or give access to every branch.');
    }
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Users & access</h1>
          <p>Who can sign in to {context.instituteName}, their role, and the branches they work in.</p>
        </div>
        <button className="primary" onClick={() => setAdding(true)}>
          Add user
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {action.error && <p className="error">{action.error}</p>}
      <Loaded resource={resource} what="users">
        {(rows) => (
          <Table
            columns={[
              { key: 'fullName', title: 'Name' },
              { key: 'email', title: 'Email', render: (v, row) => v ?? row.phone },
              { key: 'roleCode', title: 'Role', render: (v) => humanize(v) },
              {
                key: 'branchIds',
                title: 'Branches',
                render: (v, row) => (row.allBranches ? 'All branches' : branchNames(context, v)),
              },
              { key: 'status', title: 'Status', render: (v, row) => cell.status(row.activated ? v : 'INVITED') },
            ]}
            rows={rows.map((u) => ({ ...u, id: u.memberId }))}
            actions={(row) =>
              row.roleCode === 'INSTITUTE_OWNER' || row.memberId === context.memberId ? null : (
                <>
                  <button onClick={() => setEditing(row)}>Branches</button>
                  {row.roleCode !== 'TEACHER' && (
                    <button
                      disabled={action.busy}
                      onClick={() =>
                        action.run(
                          () =>
                            client.call(`/users/${row.memberId}/status`, {
                              method: 'POST',
                              body: { status: row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
                            }),
                          row.status === 'ACTIVE'
                            ? `${row.fullName} can no longer sign in.`
                            : `${row.fullName} can sign in again.`,
                        )
                      }
                    >
                      {row.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                </>
              )
            }
            empty="No staff accounts yet."
          />
        )}
      </Loaded>
      {adding && (
        <FormModal
          title="Add user"
          description="The person gets an invitation to set their own password."
          fields={[
            { name: 'fullName', label: 'Full name', max: 150 },
            { name: 'email', label: 'Email', type: 'email', max: 254, optional: true },
            { name: 'phone', label: 'Mobile', pattern: '[6-9][0-9]{9}', max: 10, optional: true },
            { name: 'roleCode', label: 'Role', type: 'select', options: STAFF_ROLES },
            ...accessFields(context),
          ]}
          initial={{ branchIds: context.selectedBranchId ? [context.selectedBranchId] : [] }}
          submitLabel="Add and invite"
          close={() => setAdding(false)}
          onSubmit={async (payload) => {
            if (!payload.email && !payload.phone) throw new Error('Enter an email or a mobile number.');
            requireBranch(payload);
            await client.call('/users', { method: 'POST', body: { branchIds: [], ...payload } });
            setAdding(false);
            refresh(`${payload.fullName} added and invited.`);
          }}
        />
      )}
      {editing && (
        <FormModal
          title={`Branches for ${editing.fullName}`}
          description={
            context.allBranches ? null : 'You can change only the branches you work in; other access is kept.'
          }
          fields={accessFields(context)}
          initial={{ allBranches: editing.allBranches, branchIds: editing.branchIds }}
          close={() => setEditing(null)}
          onSubmit={async (payload) => {
            requireBranch(payload);
            // Only branches visible here are sent; the server keeps access to other branches unchanged.
            const visible = new Set(context.branches.map((b) => b.id));
            const body = {
              branchIds: payload.allBranches ? [] : (payload.branchIds ?? []).filter((id) => visible.has(id)),
            };
            if (context.allBranches) body.allBranches = Boolean(payload.allBranches);
            await client.call(`/users/${editing.memberId}/access`, { method: 'PUT', body });
            setEditing(null);
            refresh('Access updated.');
          }}
        />
      )}
    </>
  );
}
