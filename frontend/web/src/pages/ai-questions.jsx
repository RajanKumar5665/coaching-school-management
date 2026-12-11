import React, { useState } from 'react';

import { toOptions } from '../academic-options.js';
import { humanize } from '../format.js';
import { Badge, ErrorLine, Loaded, Modal, Pager, Table, useResource } from '../ui.jsx';
import { formatDateTime } from './online-tests.jsx';

// AI question drafts (Phase 9): upload a chapter PDF, the server asks the AI (Claude) for questions, checks
// each one with the question bank's rules and keeps the valid ones as drafts. Staff read them and save the
// ones they want into the question bank; nothing reaches the bank without that step.

const TYPES = [
  ['SINGLE', 'Single choice'],
  ['MULTIPLE', 'Multiple choice'],
  ['TRUE_FALSE', 'True / false'],
  ['NUMERIC', 'Numeric answer'],
];
const TYPE_LABEL = Object.fromEntries(TYPES);
const KEYS = 'ABCDEFGH';

const correctText = (q) => {
  if (q.questionType === 'SINGLE') return q.correct;
  if (q.questionType === 'MULTIPLE') return q.correct.join(', ');
  if (q.questionType === 'TRUE_FALSE') return q.correct ? 'True' : 'False';
  return `${q.correct.value}${q.correct.tolerance ? ` ± ${q.correct.tolerance}` : ''}`;
};

function GenerateForm({ client, subjects, close, done }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const types = form.getAll('type');
    form.delete('type');
    if (!types.length) {
      setError('Choose at least one question type.');
      return;
    }
    form.set('questionTypes', types.join(','));
    setBusy(true);
    setError('');
    try {
      const { data } = await client.call('/exams/ai-questions', { method: 'POST', body: form });
      done(data);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }
  return (
    <Modal title="Draft questions from a PDF" close={close} locked={busy}>
      <form className="editor" onSubmit={submit}>
        <p>
          Upload a chapter or notes as a PDF (text, not only photos). The AI drafts questions from it; you choose which
          ones go into the question bank.
        </p>
        <label>
          Subject
          <select name="subjectId" required defaultValue="">
            <option value="" disabled>
              Select subject
            </option>
            {toOptions(subjects).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          PDF
          <input type="file" name="file" accept="application/pdf" required />
        </label>
        <label>
          How many questions
          <input type="number" name="count" min={1} max={30} defaultValue={10} required />
        </label>
        <fieldset className="checks">
          <legend>Question types</legend>
          {TYPES.map(([value, label]) => (
            <label key={value} className="checkbox">
              <input type="checkbox" name="type" value={value} defaultChecked={value === 'SINGLE'} /> {label}
            </label>
          ))}
        </fieldset>
        <label>
          Difficulty
          <select name="difficulty" defaultValue="MIXED">
            {['MIXED', 'EASY', 'MEDIUM', 'HARD'].map((d) => (
              <option key={d} value={d}>
                {humanize(d)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Focus on <small>(optional)</small>
          <input name="focus" maxLength={300} placeholder="e.g. only the section on photosynthesis" />
        </label>
        <ErrorLine error={error} />
        <button className="primary" disabled={busy}>
          {busy ? 'Drafting… this can take a minute' : 'Draft questions'}
        </button>
      </form>
    </Modal>
  );
}

function DraftSet({ client, set: initial, close, changed }) {
  const [set, setSet] = useState(initial);
  const [picked, setPicked] = useState([]);
  const [marks, setMarks] = useState('1');
  const [negative, setNegative] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const open = set.questions.filter((q) => !q.saved).map((q) => q.index);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const { data } = await client.call(`/exams/ai-questions/${set.id}/save`, {
        method: 'POST',
        body: { indexes: picked, marks: Number(marks), negativeMarks: Number(negative) },
      });
      setSet(data);
      setPicked([]);
      setNotice(`${data.questionIds.length} question(s) added to the question bank.`);
      changed();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  const toggle = (index, on) => setPicked((p) => (on ? [...p, index] : p.filter((i) => i !== index)));

  return (
    <Modal title={set.title || set.fileName} close={close} locked={busy} wide>
      <p className="muted">
        {set.subjectName} · {set.fileName} · drafted {formatDateTime(set.createdAt)} by {set.requestedByName ?? 'staff'}
      </p>
      {set.status !== 'SUCCEEDED' ? (
        <p className="error">No questions: {humanize(set.errorCode)}.</p>
      ) : (
        <>
          <p className="help">
            Check each draft against the material before saving. Saved questions can be edited in the bank.
          </p>
          <ol className="ai-drafts">
            {set.questions.map((q) => (
              <li key={q.index} className={q.saved ? 'saved' : undefined}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    disabled={q.saved || busy}
                    checked={q.saved || picked.includes(q.index)}
                    onChange={(e) => toggle(q.index, e.target.checked)}
                  />{' '}
                  <strong>{q.text}</strong>
                </label>
                {q.options.length > 0 && (
                  <ol className="ai-options">
                    {q.options.map((o, i) => (
                      <li key={i} className={[].concat(q.correct).includes(KEYS[i]) ? 'right' : undefined}>
                        <span className="option-key">{KEYS[i]}</span> {o}
                      </li>
                    ))}
                  </ol>
                )}
                <small className="muted">
                  {TYPE_LABEL[q.questionType]} · answer {correctText(q)} · {humanize(q.difficulty)}
                  {q.topic ? ` · ${q.topic}` : ''}
                  {q.saved ? ' · in the bank' : ''}
                </small>
                {q.explanation && <small className="muted">Why: {q.explanation}</small>}
              </li>
            ))}
          </ol>
          {notice && <p className="notice">{notice}</p>}
          <ErrorLine error={error} />
          {open.length > 0 && (
            <div className="toolbar">
              <div className="filters">
                <button onClick={() => setPicked(picked.length === open.length ? [] : open)} disabled={busy}>
                  {picked.length === open.length ? 'Clear' : 'Select all'}
                </button>
                <label>
                  Marks{' '}
                  <input
                    type="number"
                    min="0.25"
                    step="0.25"
                    max="100"
                    value={marks}
                    onChange={(e) => setMarks(e.target.value)}
                  />
                </label>
                <label>
                  Negative{' '}
                  <input
                    type="number"
                    min="0"
                    step="0.25"
                    max="100"
                    value={negative}
                    onChange={(e) => setNegative(e.target.value)}
                  />
                </label>
              </div>
              <button className="primary" disabled={busy || picked.length === 0} onClick={save}>
                {busy ? 'Saving…' : `Save ${picked.length || ''} to question bank`}
              </button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

export function AiQuestionDrafts({ client, options }) {
  const subjects = options?.subjects ?? [];
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState('');
  const resource = useResource(client, `/exams/ai-questions?page=${page}&limit=20`, revision);
  const reload = () => setRevision((r) => r + 1);
  async function open(row) {
    setError('');
    try {
      setDialog({ set: (await client.call(`/exams/ai-questions/${row.id}`)).data });
    } catch (failure) {
      setError(failure.message);
    }
  }
  return (
    <section className="panel">
      <div className="toolbar">
        <p className="muted">
          Draft questions for the bank from a chapter PDF. You review every draft before it is saved.
        </p>
        <button className="primary" disabled={subjects.length === 0} onClick={() => setDialog({ generate: true })}>
          Draft from PDF
        </button>
      </div>
      <ErrorLine error={error} />
      <Loaded resource={resource} what="AI drafts">
        {(rows, meta) => (
          <>
            <Table
              columns={[
                { key: 'title', title: 'Material', render: (v, r) => v || r.fileName },
                { key: 'subjectName', title: 'Subject' },
                { key: 'questionCount', title: 'Drafts' },
                { key: 'savedCount', title: 'Saved' },
                {
                  key: 'status',
                  title: 'Result',
                  render: (v, r) => (v === 'SUCCEEDED' ? <Badge value="READY" /> : `Failed: ${humanize(r.errorCode)}`),
                },
                { key: 'createdAt', title: 'When', render: formatDateTime },
                { key: 'requestedByName', title: 'By' },
              ]}
              rows={rows}
              empty="No AI drafts yet."
              actions={(row) => <button onClick={() => open(row)}>Open</button>}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog?.generate && (
        <GenerateForm
          client={client}
          subjects={subjects}
          close={() => setDialog(null)}
          done={(set) => {
            reload();
            setDialog({ set });
          }}
        />
      )}
      {dialog?.set && <DraftSet client={client} set={dialog.set} close={() => setDialog(null)} changed={reload} />}
    </section>
  );
}
