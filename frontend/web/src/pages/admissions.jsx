import React, { useState } from 'react';

import { nameOf, placementFields, toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize } from '../format.js';
import { isSchool } from '../permissions.js';
import { FormModal, Loaded, Pager, Table, Tabs, cell, useResource } from '../ui.jsx';

const MOBILE = { type: 'tel', pattern: '[6-9][0-9]{9}', help: '10-digit Indian mobile number' };

function NewAdmission({ client, context, options, close, done }) {
  const school = isSchool(context);
  const fields = [
    { name: 'fullName', label: 'Applicant name', max: 150 },
    {
      name: 'gender',
      label: 'Gender',
      type: 'select',
      optional: true,
      options: ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'].map((g) => ({ value: g, label: humanize(g) })),
    },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date', optional: true },
    { name: 'phone', label: 'Applicant mobile', optional: true, ...MOBILE },
    { name: 'email', label: 'Applicant email', type: 'email', optional: true, max: 254 },
    { name: 'guardianName', label: 'Guardian name', optional: true, max: 150 },
    { name: 'guardianPhone', label: 'Guardian mobile', optional: true, ...MOBILE },
    { name: 'address', label: 'Address', type: 'textarea', optional: true, max: 500 },
    school
      ? {
          name: 'standardId',
          label: 'Applying for class',
          type: 'select',
          optional: true,
          options: toOptions(options?.standards),
        }
      : { name: 'courseId', label: 'Course', type: 'select', optional: true, options: toOptions(options?.courses) },
    ...(school
      ? []
      : [
          {
            name: 'batchId',
            label: 'Preferred batch',
            type: 'select',
            optional: true,
            resetOn: 'courseId',
            visible: (v) => Boolean(v.courseId),
            options: [],
            optionsFor: (v) => toOptions(options?.batches.filter((b) => b.courseId === v.courseId)),
          },
        ]),
  ];
  return (
    <FormModal
      title="New admission request"
      description="An application ready for a decision. For a first contact, record an enquiry instead. At least one phone number or email is needed."
      fields={fields}
      submitLabel="Save request"
      close={close}
      onSubmit={async (payload) => {
        await client.call('/admissions', { method: 'POST', body: payload });
        done('Admission request saved.');
      }}
    />
  );
}

function Approve({ client, context, options, admission, close, done }) {
  const fields = [
    ...placementFields(context, options),
    { name: 'note', label: 'Note', type: 'textarea', optional: true },
  ];
  return (
    <FormModal
      title={`Approve ${admission.fullName}`}
      description="Approving creates the student record. Choose where the student is placed."
      fields={fields}
      initial={{
        standardId: admission.standardId ?? '',
        courseId: admission.courseId ?? '',
        batchId: admission.batchId ?? '',
      }}
      submitLabel="Approve and create student"
      close={close}
      onSubmit={async (payload) => {
        const { data } = await client.call(`/admissions/${admission.id}/approve`, {
          method: 'POST',
          body: { ...payload, version: admission.version },
        });
        done(`Approved. Student code ${data.student.studentCode}.`);
      }}
    />
  );
}

function Reject({ client, admission, close, done }) {
  return (
    <FormModal
      title={`Reject ${admission.fullName}`}
      fields={[{ name: 'note', label: 'Reason', type: 'textarea', max: 1000 }]}
      submitLabel="Reject request"
      close={close}
      onSubmit={async (payload) => {
        await client.call(`/admissions/${admission.id}/reject`, {
          method: 'POST',
          body: { ...payload, version: admission.version },
        });
        done('Admission request rejected.');
      }}
    />
  );
}

export function AdmissionsPage({ client, context }) {
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const options = useAcademicOptions(client, context);
  const resource = useResource(client, `/admissions?status=${status}&page=${page}&limit=20`, revision);
  const done = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const wanted = (row) =>
    row.standardId
      ? nameOf(options?.standards, row.standardId)
      : [nameOf(options?.courses, row.courseId), nameOf(options?.batches, row.batchId)].filter(Boolean).join(' – ') ||
        '—';
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Admissions</h1>
          <p>Admission requests from the front desk, converted enquiries and the registration QR.</p>
        </div>
        <button className="primary" onClick={() => setDialog({ kind: 'new' })}>
          New request
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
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
      <Loaded resource={resource} what="admissions">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'fullName', title: 'Applicant' },
                { key: 'wanted', title: 'Applying for', render: (_, row) => wanted(row) },
                {
                  key: 'contact',
                  title: 'Contact',
                  render: (_, row) => row.phone ?? row.guardianPhone ?? row.email ?? '—',
                },
                { key: 'source', title: 'Source', render: humanize },
                { key: 'createdAt', title: 'Received', render: (v) => formatDate(v) },
                { key: 'status', title: 'Status', render: cell.status },
                ...(status === 'PENDING' ? [] : [{ key: 'decisionNote', title: 'Note' }]),
              ]}
              rows={rows}
              actions={
                status === 'PENDING' &&
                ((row) => (
                  <>
                    <button onClick={() => setDialog({ kind: 'approve', row })}>Approve</button>
                    <button className="danger" onClick={() => setDialog({ kind: 'reject', row })}>
                      Reject
                    </button>
                  </>
                ))
              }
              empty={status === 'PENDING' ? 'No pending admission requests.' : 'Nothing here.'}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.kind === 'new' && (
        <NewAdmission client={client} context={context} options={options} close={() => setDialog(null)} done={done} />
      )}
      {dialog?.kind === 'approve' && (
        <Approve
          client={client}
          context={context}
          options={options}
          admission={dialog.row}
          close={() => setDialog(null)}
          done={done}
        />
      )}
      {dialog?.kind === 'reject' && (
        <Reject client={client} admission={dialog.row} close={() => setDialog(null)} done={done} />
      )}
    </>
  );
}
