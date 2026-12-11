import React, { useState } from 'react';

import { todayInIndia } from '../format.js';
import { FormModal, Loaded, Pager, Table, cell, useResource } from '../ui.jsx';

export function MyLeavesPage({ client }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [requesting, setRequesting] = useState(false);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, `/teachers/me/leaves?page=${page}`, revision);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>My leave</h1>
          <p>Request leave and follow its approval.</p>
        </div>
        <button className="primary" onClick={() => setRequesting(true)}>
          Request leave
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="your leave">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'fromDate', title: 'From', render: cell.date },
                { key: 'toDate', title: 'To', render: cell.date },
                { key: 'reason', title: 'Reason' },
                { key: 'status', title: 'Status', render: cell.status },
                { key: 'decisionNote', title: 'Note' },
              ]}
              rows={rows}
              empty="You have not requested leave."
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {requesting && (
        <FormModal
          title="Request leave"
          fields={[
            { name: 'fromDate', label: 'From', type: 'date' },
            { name: 'toDate', label: 'To', type: 'date' },
            { name: 'reason', label: 'Reason', type: 'textarea', max: 1000 },
          ]}
          initial={{ fromDate: todayInIndia(), toDate: todayInIndia() }}
          close={() => setRequesting(false)}
          onSubmit={async (payload) => {
            await client.call('/teachers/me/leaves', { method: 'POST', body: payload });
            setRequesting(false);
            setNotice('Leave requested. You will see the decision here.');
            setRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}
