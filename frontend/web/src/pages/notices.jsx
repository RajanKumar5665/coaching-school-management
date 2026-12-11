import React, { useState } from 'react';

import { useAcademicOptions } from '../academic-options.js';
import { formatDate } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import { Badge, ErrorLine, FormModal, Loaded, Pager, useAction, useResource } from '../ui.jsx';
import { formatDateTime, fromLocalInput } from './online-tests.jsx';

// Notice board (Phase 9). Staff who manage notifications or academics post to every student, one branch or
// any class; teachers with "send class announcements" post to a section or batch they teach (the server
// checks). Students read them in the student app; an archived notice disappears from it.

const AUDIENCES = (school) => [
  { value: 'ALL', label: 'Every student' },
  ...(school
    ? [
        { value: 'STANDARD', label: 'A class (all sections)' },
        { value: 'SECTION', label: 'One section' },
      ]
    : [
        { value: 'COURSE', label: 'A course (all batches)' },
        { value: 'BATCH', label: 'One batch' },
      ]),
];

const targetOptions = (options, audience) => {
  if (!options) return [];
  const standardName = (id) => options.standards.find((s) => s.id === id)?.name;
  const courseName = (id) => options.courses.find((c) => c.id === id)?.name;
  switch (audience) {
    case 'STANDARD':
      return options.standards.map((s) => ({ value: s.id, label: s.name }));
    case 'SECTION':
      return options.sections.map((s) => ({ value: s.id, label: `${standardName(s.standardId) ?? ''} – ${s.name}` }));
    case 'COURSE':
      return options.courses.map((c) => ({ value: c.id, label: c.name }));
    case 'BATCH':
      return options.batches.map((b) => ({ value: b.id, label: `${courseName(b.courseId) ?? ''} – ${b.name}` }));
    default:
      return [];
  }
};

function NoticeForm({ client, context, options, notice, close, saved }) {
  const manager = can(context, P.MANAGE_NOTIFICATIONS, P.MANAGE_ACADEMICS);
  const allBranches = can(context, P.ACCESS_ALL_BRANCHES);
  const school = isSchool(context);
  const audiences = AUDIENCES(school).filter((a) => manager || ['SECTION', 'BATCH'].includes(a.value));
  const fields = notice
    ? [
        { name: 'title', label: 'Title', max: 150 },
        { name: 'body', label: 'Message', type: 'textarea', max: 4000 },
        { name: 'expiresOn', label: 'Show until', type: 'date', optional: true },
        { name: 'pinned', label: 'Pin to the top', type: 'checkbox' },
      ]
    : [
        { name: 'audience', label: 'Send to', type: 'select', options: audiences },
        {
          name: 'targetId',
          label: school ? 'Class' : 'Course or batch',
          type: 'select',
          optionsFor: (v) => targetOptions(options, v.audience),
          visible: (v) => v.audience && v.audience !== 'ALL',
          resetOn: 'audience',
        },
        ...(context.branches.length > 1 || !allBranches
          ? [
              {
                name: 'branchId',
                label: 'Branch',
                type: 'select',
                optional: allBranches,
                placeholder: allBranches ? 'All branches' : 'Select branch',
                options: context.branches.map((b) => ({ value: b.id, label: b.name })),
                visible: (v) => v.audience === 'ALL',
              },
            ]
          : []),
        { name: 'title', label: 'Title', max: 150 },
        { name: 'body', label: 'Message', type: 'textarea', max: 4000 },
        {
          name: 'publishAt',
          label: 'Publish at',
          type: 'datetime-local',
          optional: true,
          help: 'Leave empty to publish now. Up to 60 days ahead.',
        },
        { name: 'expiresOn', label: 'Show until', type: 'date', optional: true },
        { name: 'pinned', label: 'Pin to the top', type: 'checkbox' },
      ];
  return (
    <FormModal
      title={notice ? `Edit ${notice.title}` : 'Post a notice'}
      description={
        notice ? `Sent to ${notice.audienceLabel}. The audience cannot change; archive and post again instead.` : null
      }
      fields={fields}
      initial={
        notice
          ? { title: notice.title, body: notice.body, expiresOn: notice.expiresOn ?? '', pinned: notice.pinned }
          : {
              audience: audiences[0]?.value,
              pinned: false,
              branchId: allBranches ? '' : (context.selectedBranchId ?? ''),
            }
      }
      submitLabel={notice ? 'Save' : 'Post'}
      close={close}
      onSubmit={async (_payload, v) => {
        if (notice) {
          await client.call(`/notices/${notice.id}`, {
            method: 'PATCH',
            body: {
              version: notice.version,
              title: v.title,
              body: v.body,
              pinned: Boolean(v.pinned),
              expiresOn: v.expiresOn || null,
            },
          });
          saved('Notice updated.');
          return;
        }
        await client.call('/notices', {
          method: 'POST',
          body: {
            audience: v.audience,
            ...(v.audience !== 'ALL' && { targetId: v.targetId }),
            ...(v.audience === 'ALL' && { branchId: v.branchId || null }),
            title: v.title,
            body: v.body,
            pinned: Boolean(v.pinned),
            ...(v.publishAt && { publishAt: fromLocalInput(v.publishAt) }),
            ...(v.expiresOn && { expiresOn: v.expiresOn }),
          },
        });
        saved(v.publishAt ? 'Notice scheduled.' : 'Notice posted.');
      }}
    />
  );
}

export function NoticesPage({ client, context }) {
  const options = useAcademicOptions(client, context);
  const [status, setStatus] = useState('PUBLISHED');
  const [mine, setMine] = useState(false);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [modal, setModal] = useState(null);
  const [notice, setNotice] = useState('');
  const query = new URLSearchParams({ page, limit: 20, status, mine: String(mine) });
  const resource = useResource(client, `/notices?${query}`, revision);
  const changed = (message) => {
    setModal(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const archive = useAction(changed);
  const now = Date.now();
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Notice board</h1>
          <p>Notices appear in the student app for the students they are sent to.</p>
        </div>
        <button className="primary" onClick={() => setModal({})}>
          Post a notice
        </button>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <ErrorLine error={archive.error} />
      <div className="toolbar">
        <div className="filters">
          <select aria-label="Status" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
            <option value="PUBLISHED">Current</option>
            <option value="ARCHIVED">Archived</option>
          </select>
          <label className="checkbox">
            <input type="checkbox" checked={mine} onChange={(e) => (setMine(e.target.checked), setPage(1))} /> Posted by
            me
          </label>
        </div>
      </div>
      <Loaded resource={resource} what="notices">
        {(items, meta) => (
          <>
            {items.length === 0 ? (
              <p className="empty">{status === 'PUBLISHED' ? 'No current notices.' : 'No archived notices.'}</p>
            ) : (
              <ul className="agenda">
                {items.map((n) => {
                  const scheduled = new Date(n.publishAt).getTime() > now;
                  return (
                    <li key={n.id} className="agenda-item">
                      <span className="agenda-date">{formatDateTime(n.publishAt)}</span>
                      <div>
                        <strong>
                          {n.pinned && <Badge value="PINNED" />} {n.title}
                        </strong>
                        <span className="kind">
                          To {n.audienceLabel}
                          {scheduled ? ' · scheduled' : ''}
                          {n.expiresOn ? ` · until ${formatDate(n.expiresOn)}` : ''}
                        </span>
                        <small>By {n.createdByName ?? 'staff'}</small>
                        <p className="pre-wrap">{n.body}</p>
                      </div>
                      {n.status === 'PUBLISHED' && (
                        <div className="actions">
                          <button onClick={() => setModal({ notice: n })}>Edit</button>
                          <button
                            className="danger"
                            disabled={archive.busy}
                            onClick={() =>
                              window.confirm(`Archive "${n.title}"? Students will no longer see it.`) &&
                              archive.run(
                                () =>
                                  client.call(`/notices/${n.id}/archive`, {
                                    method: 'POST',
                                    body: { version: n.version },
                                  }),
                                'Notice archived.',
                              )
                            }
                          >
                            Archive
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {modal && (
        <NoticeForm
          client={client}
          context={context}
          options={options}
          notice={modal.notice}
          close={() => setModal(null)}
          saved={changed}
        />
      )}
    </>
  );
}
