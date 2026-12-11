import React, { useState } from 'react';

import { groupOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import { Badge, ErrorLine, Facts, FormModal, Loaded, Modal, Pager, Table, useAction, useResource } from '../ui.jsx';

const FILE_TYPES = 'application/pdf,image/png,image/jpeg,image/webp';
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const formatDue = (value) => (value ? dateTime.format(new Date(value)) : '—');
const isPast = (value) => new Date(value).getTime() < Date.now();
/** ISO instant -> value for <input type="datetime-local"> in the browser's time zone. */
const toLocalInput = (value) => {
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const tomorrowAt = (hour) => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return toLocalInput(d.toISOString());
};

/** Subjects that can be set for a section (its class, or shared) or a batch (its course, or shared). */
const subjectsFor = (options, group) =>
  options.subjects.filter((s) =>
    group.sectionId
      ? !s.courseId && (!s.standardId || s.standardId === group.standardId)
      : !s.standardId && (!s.courseId || s.courseId === group.courseId),
  );

const pickFile = (file) => {
  if (!file) throw new Error('Choose a file.');
  if (file.size > MAX_FILE_BYTES) throw new Error('A file can be at most 10 MB.');
  const form = new FormData();
  form.append('file', file);
  return form;
};

function FileList({ client, homeworkId, files, onRemove, busy }) {
  const [error, setError] = useState('');
  if (!files.length) return <p className="empty">No files.</p>;
  const open = async (file) => {
    setError('');
    try {
      const { data } = await client.call(`/homework/${homeworkId}/files/${file.id}/download`);
      window.open(data.url, '_blank', 'noopener');
    } catch (failure) {
      setError(failure.message);
    }
  };
  return (
    <>
      <ul className="file-list">
        {files.map((f) => (
          <li key={f.id}>
            <button className="link" onClick={() => open(f)}>
              {f.fileName}
            </button>
            <small>{Math.max(1, Math.round(f.sizeBytes / 1024))} KB</small>
            {onRemove && (
              <button className="danger" disabled={busy} onClick={() => onRemove(f)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <ErrorLine error={error} />
    </>
  );
}

function HomeworkForm({ client, context, options, groups, homework, close, saved }) {
  const school = isSchool(context);
  const fields = [
    ...(homework
      ? []
      : [
          {
            name: 'groupKey',
            label: school ? 'Section' : 'Batch',
            type: 'select',
            options: groups.map((g) => ({ value: g.key, label: g.label })),
            placeholder: groups.length ? undefined : 'You have no classes to set homework for',
          },
          {
            name: 'subjectId',
            label: 'Subject',
            type: 'select',
            options: [],
            resetOn: 'groupKey',
            visible: (v) => Boolean(v.groupKey),
            optionsFor: (v) => {
              const group = groups.find((g) => g.key === v.groupKey);
              return group ? subjectsFor(options, group).map((s) => ({ value: s.id, label: s.name })) : [];
            },
          },
        ]),
    {
      name: 'kind',
      label: 'Type',
      type: 'select',
      options: [
        { value: 'HOMEWORK', label: 'Homework' },
        { value: 'ASSIGNMENT', label: 'Assignment' },
      ],
    },
    { name: 'title', label: 'Title', max: 160 },
    { name: 'instructions', label: 'Instructions', type: 'textarea', optional: true, max: 5000 },
    { name: 'dueAt', label: 'Deadline', type: 'datetime-local' },
    {
      name: 'maxMarks',
      label: 'Maximum marks',
      type: 'number',
      optional: true,
      min: 1,
      max: 1000,
      help: 'Leave empty for homework that is checked but not marked.',
    },
    { name: 'allowLate', label: 'Accept submissions after the deadline', type: 'checkbox' },
  ];
  const initial = homework
    ? {
        kind: homework.kind,
        title: homework.title,
        instructions: homework.instructions ?? '',
        dueAt: toLocalInput(homework.dueAt),
        maxMarks: homework.maxMarks ?? '',
        allowLate: homework.allowLate,
      }
    : { kind: 'HOMEWORK', dueAt: tomorrowAt(9), allowLate: false };
  return (
    <FormModal
      title={homework ? `Edit ${homework.title}` : 'Set homework'}
      description={homework ? undefined : 'Attach worksheets or files after saving.'}
      fields={fields}
      initial={initial}
      close={close}
      submitLabel={homework ? 'Save' : 'Set homework'}
      onSubmit={async (_payload, v) => {
        const body = {
          kind: v.kind,
          title: v.title,
          instructions: v.instructions || (homework ? null : undefined),
          dueAt: new Date(v.dueAt).toISOString(),
          maxMarks: v.maxMarks === '' || v.maxMarks == null ? (homework ? null : undefined) : Number(v.maxMarks),
          allowLate: Boolean(v.allowLate),
        };
        if (homework) {
          const { data } = await client.call(`/homework/${homework.id}`, {
            method: 'PATCH',
            body: { ...body, version: homework.version },
          });
          saved('Homework updated.', data);
        } else {
          const group = groups.find((g) => g.key === v.groupKey);
          const { data } = await client.call('/homework', {
            method: 'POST',
            body: {
              ...(group.sectionId ? { sectionId: group.sectionId } : { batchId: group.batchId }),
              subjectId: v.subjectId,
              ...body,
            },
          });
          saved('Homework set.', data);
        }
      }}
    />
  );
}

function RecordModal({ client, homework, student, close, saved }) {
  const [file, setFile] = useState(null);
  return (
    <FormModal
      title={`Record work of ${student.fullName}`}
      description={isPast(homework.dueAt) ? 'The deadline has passed; this submission will be marked late.' : undefined}
      fields={[{ name: 'answerText', label: 'Answer or note', type: 'textarea', optional: true, max: 5000 }]}
      initial={{ answerText: student.answerText ?? '' }}
      submitLabel="Save submission"
      close={close}
      onSubmit={async (_payload, v) => {
        const path = `/homework/${homework.id}/submissions/${student.studentId}`;
        await client.call(path, {
          method: 'PUT',
          body: { answerText: v.answerText || null, ...(student.version ? { version: student.version } : {}) },
        });
        if (file) await client.call(`${path}/files`, { method: 'POST', body: pickFile(file) });
        saved(`Submission of ${student.fullName} saved.`);
      }}
    >
      {() => (
        <label htmlFor="submission-file">
          Scanned work <small>(optional; PDF or image, up to 10 MB)</small>
          <input
            id="submission-file"
            type="file"
            accept={FILE_TYPES}
            onChange={(e) => setFile(e.target.files[0] ?? null)}
          />
        </label>
      )}
    </FormModal>
  );
}

function ReviewModal({ client, homework, student, close, saved }) {
  const resource = useResource(client, `/homework/${homework.id}/submissions/${student.studentId}`);
  return (
    <Modal title={`Review ${student.fullName}`} close={close} wide>
      <Loaded resource={resource} what="the submission">
        {(submission) => (
          <div className="editor">
            <Facts
              items={[
                ['Handed in', formatDue(submission.submittedAt) + (submission.isLate ? ' (late)' : '')],
                ['Status', humanize(submission.status)],
              ]}
            />
            <h3>Answer</h3>
            <p className="answer">{submission.answerText || 'No text; see the files.'}</p>
            <h3>Files</h3>
            <FileList client={client} homeworkId={homework.id} files={submission.files} />
            <ReviewForm client={client} homework={homework} student={student} submission={submission} saved={saved} />
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

function ReviewForm({ client, homework, student, submission, saved }) {
  const [outcome, setOutcome] = useState('REVIEWED');
  const [marks, setMarks] = useState(submission.marks ?? '');
  const [feedback, setFeedback] = useState(submission.feedback ?? '');
  const action = useAction(saved);
  const submit = (event) => {
    event.preventDefault();
    action.run(async () => {
      await client.call(`/homework/${homework.id}/submissions/${student.studentId}/review`, {
        method: 'POST',
        body: {
          outcome,
          marks: outcome === 'REVIEWED' && marks !== '' ? Number(marks) : null,
          feedback: feedback.trim() || null,
          version: submission.version,
        },
      });
      return outcome === 'RETURNED' ? `Returned to ${student.fullName} for redo.` : `${student.fullName} reviewed.`;
    });
  };
  return (
    <form onSubmit={submit}>
      <fieldset className="choice">
        <legend>Decision</legend>
        <label className="checkbox">
          <input type="radio" checked={outcome === 'REVIEWED'} onChange={() => setOutcome('REVIEWED')} /> Accept and
          mark
        </label>
        <label className="checkbox">
          <input type="radio" checked={outcome === 'RETURNED'} onChange={() => setOutcome('RETURNED')} /> Return for
          redo
        </label>
      </fieldset>
      {outcome === 'REVIEWED' && homework.maxMarks != null && (
        <label htmlFor="review-marks">
          Marks (out of {homework.maxMarks}) <small>(optional)</small>
          <input
            id="review-marks"
            type="number"
            min="0"
            max={homework.maxMarks}
            step="0.5"
            value={marks}
            onChange={(e) => setMarks(e.target.value)}
          />
        </label>
      )}
      <label htmlFor="review-feedback">
        Feedback {outcome === 'REVIEWED' && <small>(optional)</small>}
        <textarea
          id="review-feedback"
          maxLength={2000}
          required={outcome === 'RETURNED'}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      </label>
      <ErrorLine error={action.error} />
      <button className="primary" disabled={action.busy}>
        {action.busy ? 'Saving…' : outcome === 'RETURNED' ? 'Return for redo' : 'Save review'}
      </button>
    </form>
  );
}

const STATE_LABELS = {
  PENDING: 'Not yet',
  MISSING: 'Missing',
  SUBMITTED: 'To review',
  REVIEWED: 'Reviewed',
  RETURNED: 'Returned',
};

function Submissions({ client, homework, manage, revision, changed }) {
  const resource = useResource(client, `/homework/${homework.id}/submissions`, revision);
  const [modal, setModal] = useState(null);
  const done = (message) => {
    setModal(null);
    changed(message);
  };
  return (
    <Loaded resource={resource} what="the submissions">
      {({ students }) => (
        <>
          <Table
            columns={[
              { key: 'rollNumber', title: 'Roll', render: (v) => v ?? '—' },
              { key: 'fullName', title: 'Student' },
              {
                key: 'state',
                title: 'Status',
                render: (v, s) => (
                  <>
                    <span className={'badge state-' + v.toLowerCase()}>{STATE_LABELS[v]}</span>
                    {s.isLate && <span className="tag">Late</span>}
                  </>
                ),
              },
              { key: 'submittedAt', title: 'Handed in', render: (v) => (v ? formatDue(v) : '—') },
              {
                key: 'marks',
                title: 'Marks',
                render: (v) => (v == null ? '—' : homework.maxMarks ? `${v} / ${homework.maxMarks}` : v),
              },
            ]}
            rows={students}
            empty="No students in this class yet."
            actions={
              manage &&
              ((s) => (
                <>
                  {s.state !== 'REVIEWED' && homework.status === 'OPEN' && (
                    <button onClick={() => setModal({ kind: 'record', student: s })}>
                      {s.submissionId ? 'Update' : 'Record'}
                    </button>
                  )}
                  {s.submissionId && (
                    <button onClick={() => setModal({ kind: 'review', student: s })}>
                      {s.state === 'REVIEWED' ? 'Re-mark' : 'Review'}
                    </button>
                  )}
                </>
              ))
            }
          />
          {modal?.kind === 'record' && (
            <RecordModal
              client={client}
              homework={homework}
              student={modal.student}
              close={() => setModal(null)}
              saved={done}
            />
          )}
          {modal?.kind === 'review' && (
            <ReviewModal
              client={client}
              homework={homework}
              student={modal.student}
              close={() => setModal(null)}
              saved={done}
            />
          )}
        </>
      )}
    </Loaded>
  );
}

function HomeworkDetail({ client, context, options, groups, id, close, changedList }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [file, setFile] = useState(null);
  const resource = useResource(client, `/homework/${id}`, revision);
  const changed = (message) => {
    setNotice(message);
    setEditing(false);
    setRevision((r) => r + 1);
    changedList();
  };
  const action = useAction(changed);
  const canManage = can(context, P.MANAGE_ACADEMICS, P.MANAGE_ASSIGNMENTS);
  return (
    <Modal title="Homework" close={close} wide>
      <Loaded resource={resource} what="the homework">
        {(hw) => (
          <div className="editor homework-detail">
            <header className="detail-head">
              <div>
                <h3>{hw.title}</h3>
                <p>
                  {humanize(hw.kind)} · {hw.subjectName} · {hw.groupName}
                </p>
              </div>
              <Badge value={hw.status} />
            </header>
            {notice && (
              <p className="notice" role="status">
                {notice}
              </p>
            )}
            <Facts
              items={[
                ['Set on', formatDate(hw.assignedOn)],
                ['Deadline', formatDue(hw.dueAt) + (isPast(hw.dueAt) ? ' (passed)' : '')],
                ['Late work', hw.allowLate ? 'Accepted' : 'Not accepted'],
                ['Maximum marks', hw.maxMarks ?? 'Not marked'],
                ['Handed in', `${hw.submittedCount} of ${hw.studentCount}`],
                ['To review', hw.toReviewCount],
              ]}
            />
            {hw.instructions && <p className="answer">{hw.instructions}</p>}
            <ErrorLine error={action.error} />
            {canManage && (
              <div className="actions">
                <button onClick={() => setEditing(true)}>Edit</button>
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(
                      () =>
                        client.call(`/homework/${hw.id}`, {
                          method: 'PATCH',
                          body: { version: hw.version, status: hw.status === 'OPEN' ? 'CLOSED' : 'OPEN' },
                        }),
                      hw.status === 'OPEN' ? 'Closed: no more submissions.' : 'Reopened for submissions.',
                    )
                  }
                >
                  {hw.status === 'OPEN' ? 'Close submissions' : 'Reopen'}
                </button>
                <button
                  className="danger"
                  disabled={action.busy}
                  onClick={() =>
                    window.confirm(`Remove "${hw.title}"? Its submissions stay on record.`) &&
                    action.run(async () => {
                      await client.call(`/homework/${hw.id}`, { method: 'DELETE', body: { version: hw.version } });
                      changedList('Homework removed.');
                      close();
                    })
                  }
                >
                  Remove
                </button>
              </div>
            )}
            <h3>Attachments</h3>
            <FileList
              client={client}
              homeworkId={hw.id}
              files={hw.attachments}
              busy={action.busy}
              onRemove={
                canManage &&
                ((f) =>
                  window.confirm(`Remove ${f.fileName}?`) &&
                  action.run(
                    () =>
                      client.call(`/homework/${hw.id}/files/${f.id}`, {
                        method: 'DELETE',
                        body: { version: f.version },
                      }),
                    'Attachment removed.',
                  ))
              }
            />
            {canManage && (
              <form
                className="inline-upload"
                onSubmit={(e) => {
                  e.preventDefault();
                  action.run(async () => {
                    await client.call(`/homework/${hw.id}/attachments`, { method: 'POST', body: pickFile(file) });
                    setFile(null);
                    e.target.reset();
                    return 'Attachment added.';
                  });
                }}
              >
                <label htmlFor="homework-file">
                  Add a file <small>(PDF or image, up to 10 MB)</small>
                  <input
                    id="homework-file"
                    type="file"
                    accept={FILE_TYPES}
                    onChange={(e) => setFile(e.target.files[0] ?? null)}
                  />
                </label>
                <button disabled={!file || action.busy}>Upload</button>
              </form>
            )}
            <h3>Submissions</h3>
            <Submissions client={client} homework={hw} manage={canManage} revision={revision} changed={changed} />
            {editing && (
              <HomeworkForm
                client={client}
                context={context}
                options={options}
                groups={groups}
                homework={hw}
                close={() => setEditing(false)}
                saved={changed}
              />
            )}
          </div>
        )}
      </Loaded>
    </Modal>
  );
}

/** Homework and assignments: set them for a class, attach files, record and review submissions. */
export function HomeworkPage({ client, context }) {
  const options = useAcademicOptions(client, context);
  const manager = can(context, P.MANAGE_ACADEMICS);
  const canSet = can(context, P.MANAGE_ACADEMICS, P.MANAGE_ASSIGNMENTS);
  // Teachers set homework only for their own classes; the server checks the subject too.
  const scoped = useResource(client, !manager && can(context, P.MANAGE_ASSIGNMENTS) ? '/attendance/groups' : null);
  const [filters, setFilters] = useState({ groupKey: '', status: 'OPEN', due: '', mine: false });
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [notice, setNotice] = useState('');

  const all = groupOptions(context, options);
  const mine = manager
    ? all
    : all.filter((g) =>
        (scoped?.payload?.data ?? []).some((s) =>
          g.sectionId ? s.sectionId === g.sectionId : s.batchId === g.batchId,
        ),
      );
  const group = all.find((g) => g.key === filters.groupKey);
  const query = new URLSearchParams({ page: String(page), limit: '20', sortBy: 'dueAt' });
  if (group) query.set(group.sectionId ? 'sectionId' : 'batchId', group.sectionId ?? group.batchId);
  if (filters.status) query.set('status', filters.status);
  if (filters.due) {
    query.set('due', filters.due);
    query.set('sortOrder', filters.due === 'UPCOMING' ? 'asc' : 'desc');
  }
  if (filters.mine) query.set('mine', 'true');
  const resource = useResource(client, `/homework?${query}`, revision);
  const refresh = (message) => {
    if (message) setNotice(message);
    setRevision((r) => r + 1);
  };
  const setFilter = (name, value) => {
    setFilters((f) => ({ ...f, [name]: value }));
    setPage(1);
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Homework & assignments</h1>
          <p>Set work with a deadline, attach files, then record and review what students hand in.</p>
        </div>
        {canSet && (
          <button className="primary" disabled={!options} onClick={() => setCreating(true)}>
            Set homework
          </button>
        )}
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <div className="toolbar">
        <label>
          {isSchool(context) ? 'Section' : 'Batch'}
          <select value={filters.groupKey} onChange={(e) => setFilter('groupKey', e.target.value)}>
            <option value="">All</option>
            {(manager ? all : mine).map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">All</option>
            <option value="OPEN">Open</option>
            <option value="CLOSED">Closed</option>
          </select>
        </label>
        <label>
          Deadline
          <select value={filters.due} onChange={(e) => setFilter('due', e.target.value)}>
            <option value="">Any</option>
            <option value="UPCOMING">Coming up</option>
            <option value="PAST">Passed</option>
          </select>
        </label>
        {canSet && (
          <label className="checkbox">
            <input type="checkbox" checked={filters.mine} onChange={(e) => setFilter('mine', e.target.checked)} /> Set
            by me
          </label>
        )}
      </div>
      <Loaded resource={resource} what="homework">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                {
                  key: 'title',
                  title: 'Title',
                  render: (v, h) => (
                    <>
                      <strong>{v}</strong>
                      {h.kind === 'ASSIGNMENT' && <span className="tag">Assignment</span>}
                    </>
                  ),
                },
                { key: 'groupName', title: isSchool(context) ? 'Class' : 'Batch' },
                { key: 'subjectName', title: 'Subject' },
                {
                  key: 'dueAt',
                  title: 'Deadline',
                  render: (v, h) => (
                    <>
                      {formatDue(v)}
                      {h.status === 'OPEN' && isPast(v) && <span className="tag">Passed</span>}
                    </>
                  ),
                },
                { key: 'submittedCount', title: 'Handed in', render: (v, h) => `${v} / ${h.studentCount}` },
                { key: 'toReviewCount', title: 'To review' },
                { key: 'status', title: 'Status', render: (v) => <Badge value={v} /> },
              ]}
              rows={rows}
              empty={canSet ? 'No homework here. Use "Set homework" to add some.' : 'No homework here.'}
              actions={(h) => <button onClick={() => setOpenId(h.id)}>Open</button>}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {creating && options && (
        <HomeworkForm
          client={client}
          context={context}
          options={options}
          groups={mine}
          close={() => setCreating(false)}
          saved={(message, hw) => {
            setCreating(false);
            refresh(message);
            setOpenId(hw.id);
          }}
        />
      )}
      {openId && options && (
        <HomeworkDetail
          client={client}
          context={context}
          options={options}
          groups={mine}
          id={openId}
          close={() => setOpenId(null)}
          changedList={refresh}
        />
      )}
    </>
  );
}
