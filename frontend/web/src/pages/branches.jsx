import React, { useState } from 'react';

import { humanize } from '../format.js';
import { FormModal, Loaded, Table, cell, useAction, useResource } from '../ui.jsx';

const contactFields = [
  { name: 'address', label: 'Address', type: 'textarea', max: 500, optional: true },
  { name: 'phone', label: 'Phone', optional: true, pattern: '[0-9+][0-9 \\-]{6,19}', max: 20 },
  { name: 'email', label: 'Email', type: 'email', optional: true, max: 254 },
];

const createFields = [
  {
    name: 'code',
    label: 'Code',
    max: 20,
    pattern: '[A-Za-z0-9][A-Za-z0-9\\-]{1,19}',
    help: 'Short and unique, for example NORTH or CITY-2.',
  },
  { name: 'name', label: 'Name', max: 120 },
  {
    name: 'branchType',
    label: 'Type',
    type: 'select',
    options: [
      { value: 'SCHOOL', label: 'School' },
      { value: 'COACHING', label: 'Coaching' },
    ],
  },
  ...contactFields,
];

const editFields = [{ name: 'name', label: 'Name', max: 120 }, ...contactFields];

/** Branches of the organisation. Adding and (de)activating need access to every branch (checked on the server). */
export function BranchesPage({ client, context, refreshContext }) {
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/branches', revision);
  const action = useAction((message) => {
    setNotice(message);
    setRevision((r) => r + 1);
    refreshContext();
  });

  const done = (message) => {
    setAdding(false);
    setEditing(null);
    setNotice(message);
    setRevision((r) => r + 1);
    refreshContext();
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Branches</h1>
          <p>Each campus or centre of {context.instituteName}. Staff see only the branches they are given.</p>
        </div>
        {context.allBranches && (
          <button className="primary" onClick={() => setAdding(true)}>
            Add branch
          </button>
        )}
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {action.error && <p className="error">{action.error}</p>}
      <Loaded resource={resource} what="branches">
        {(rows) => (
          <Table
            columns={[
              { key: 'name', title: 'Name', render: (v, row) => (row.isDefault ? `${v} (default)` : v) },
              { key: 'code', title: 'Code' },
              { key: 'branchType', title: 'Type', render: (v) => humanize(v) },
              { key: 'phone', title: 'Phone' },
              { key: 'status', title: 'Status', render: cell.status },
            ]}
            rows={rows}
            actions={(row) => (
              <>
                <button onClick={() => setEditing(row)}>Edit</button>
                {context.allBranches && !row.isDefault && (
                  <button
                    disabled={action.busy}
                    onClick={() =>
                      action.run(
                        () =>
                          client.call(`/branches/${row.id}`, {
                            method: 'PATCH',
                            body: { version: row.version, status: row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
                          }),
                        row.status === 'ACTIVE' ? `${row.name} deactivated.` : `${row.name} activated.`,
                      )
                    }
                  >
                    {row.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </button>
                )}
              </>
            )}
          />
        )}
      </Loaded>
      {adding && (
        <FormModal
          title="Add branch"
          fields={createFields}
          initial={{ branchType: context.instituteType }}
          submitLabel="Add branch"
          close={() => setAdding(false)}
          onSubmit={async (payload) => {
            await client.call('/branches', { method: 'POST', body: { ...payload, code: payload.code.toUpperCase() } });
            done(`${payload.name} added. Give staff access to it from Users & access.`);
          }}
        />
      )}
      {editing && (
        <FormModal
          title={`Edit ${editing.name}`}
          fields={editFields}
          initial={{
            name: editing.name,
            address: editing.address ?? '',
            phone: editing.phone ?? '',
            email: editing.email ?? '',
          }}
          close={() => setEditing(null)}
          onSubmit={async (payload, values) => {
            // Cleared optional fields are sent as null so they are removed.
            const body = { version: editing.version, ...payload };
            for (const f of ['address', 'phone', 'email']) if (!values[f]) body[f] = null;
            await client.call(`/branches/${editing.id}`, { method: 'PATCH', body });
            done('Branch saved.');
          }}
        />
      )}
    </>
  );
}
