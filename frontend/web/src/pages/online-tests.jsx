import React, { useRef, useState } from 'react';

import { toOptions } from '../academic-options.js';
import { formatDate, humanize } from '../format.js';
import { Badge, ErrorLine, Loaded, Modal, Pager, Table, useAction, useResource } from '../ui.jsx';

// Online tests (Phase 7B): the question bank, a paper's questions (copies of bank questions) and the
// attempts monitor. Students take the tests in the student app (/student).

const TYPES = [
  ['SINGLE', 'Single choice'],
  ['MULTIPLE', 'Multiple choice'],
  ['TRUE_FALSE', 'True / false'],
  ['NUMERIC', 'Numeric answer'],
];
const TYPE_LABEL = Object.fromEntries(TYPES);
const KEYS = 'ABCDEFGH';
const num = (v) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, ''));

/** datetime-local value (local time) <-> ISO instant. */
export const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const fromLocalInput = (value) => (value ? new Date(value).toISOString() : null);
export const formatDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

const answerText = (q) => {
  switch (q.questionType) {
    case 'SINGLE':
      return q.answer.key;
    case 'MULTIPLE':
      return q.answer.keys.join(', ');
    case 'TRUE_FALSE':
      return q.answer.value ? 'True' : 'False';
    default:
      return `${q.answer.value}${q.answer.tolerance ? ` ± ${q.answer.tolerance}` : ''}`;
  }
};

/** Add or edit a bank question. Choice questions edit their options and tick the correct ones. */
function QuestionForm({ client, subjects, question, close, saved, footer }) {
  const editing = Boolean(question);
  const [form, setForm] = useState(() =>
    editing
      ? {
          subjectId: question.subjectId,
          questionType: question.questionType,
          text: question.text,
          options: question.options.length ? question.options.map((o) => o.text) : ['', '', '', ''],
          picked:
            question.questionType === 'SINGLE'
              ? [question.answer.key]
              : question.questionType === 'MULTIPLE'
                ? question.answer.keys
                : [],
          truth: question.questionType === 'TRUE_FALSE' ? String(question.answer.value) : 'true',
          value: question.questionType === 'NUMERIC' ? String(question.answer.value) : '',
          tolerance: question.questionType === 'NUMERIC' ? String(question.answer.tolerance ?? 0) : '0',
          marks: String(question.marks),
          negativeMarks: String(question.negativeMarks),
          difficulty: question.difficulty,
          topic: question.topic ?? '',
          explanation: question.explanation ?? '',
        }
      : {
          subjectId: '',
          questionType: 'SINGLE',
          text: '',
          options: ['', '', '', ''],
          picked: [],
          truth: 'true',
          value: '',
          tolerance: '0',
          marks: '1',
          negativeMarks: '0',
          difficulty: 'MEDIUM',
          topic: '',
          explanation: '',
        },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const choice = ['SINGLE', 'MULTIPLE'].includes(form.questionType);

  const togglePick = (key) =>
    set({
      picked:
        form.questionType === 'SINGLE'
          ? [key]
          : form.picked.includes(key)
            ? form.picked.filter((k) => k !== key)
            : [...form.picked, key],
    });

  async function submit(event) {
    event.preventDefault();
    const options = form.options.map((o) => o.trim()).filter(Boolean);
    let correct;
    if (choice) {
      const keys = form.picked.filter((k) => KEYS.indexOf(k) < options.length);
      if (keys.length === 0) return setError('Tick the correct option.');
      correct = form.questionType === 'SINGLE' ? keys[0] : keys;
    } else if (form.questionType === 'TRUE_FALSE') {
      correct = form.truth === 'true';
    } else {
      if (form.value === '' || !Number.isFinite(Number(form.value))) return setError('Enter the numeric answer.');
      correct = { value: Number(form.value), tolerance: Number(form.tolerance || 0) };
    }
    const body = {
      text: form.text.trim(),
      correct,
      ...(choice && { options }),
      marks: Number(form.marks),
      negativeMarks: Number(form.negativeMarks || 0),
      difficulty: form.difficulty,
      topic: form.topic.trim() || null,
      explanation: form.explanation.trim() || null,
    };
    setBusy(true);
    setError('');
    try {
      if (editing) {
        await client.call(`/exams/questions/${question.id}`, {
          method: 'PATCH',
          body: { version: question.version, ...body },
        });
      } else {
        await client.call('/exams/questions', {
          method: 'POST',
          body: { subjectId: form.subjectId, questionType: form.questionType, ...body },
        });
      }
      saved(editing ? 'Question updated.' : 'Question added to the bank.');
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? 'Edit question' : 'Add question'} close={close} locked={busy} wide>
      <form className="editor question-form" onSubmit={submit}>
        {editing ? (
          <p className="muted-note">
            {question.subjectName} · {TYPE_LABEL[question.questionType]}. Tests that already use this question keep
            their own copy.
          </p>
        ) : (
          <div className="form-row">
            <label>
              Subject
              <select required value={form.subjectId} onChange={(e) => set({ subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {toOptions(subjects).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Type
              <select value={form.questionType} onChange={(e) => set({ questionType: e.target.value, picked: [] })}>
                {TYPES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <label>
          Question
          <textarea
            required
            minLength={3}
            maxLength={4000}
            value={form.text}
            onChange={(e) => set({ text: e.target.value })}
          />
        </label>
        {choice && (
          <fieldset className="option-list">
            <legend>Options — tick the correct {form.questionType === 'SINGLE' ? 'one' : 'ones'}</legend>
            {form.options.map((text, i) => (
              <div className="option-row" key={KEYS[i]}>
                <input
                  type={form.questionType === 'SINGLE' ? 'radio' : 'checkbox'}
                  name="correct"
                  aria-label={`Option ${KEYS[i]} is correct`}
                  checked={form.picked.includes(KEYS[i])}
                  onChange={() => togglePick(KEYS[i])}
                />
                <span className="option-key">{KEYS[i]}</span>
                <input
                  aria-label={`Option ${KEYS[i]}`}
                  maxLength={500}
                  value={text}
                  onChange={(e) => set({ options: form.options.map((o, j) => (j === i ? e.target.value : o)) })}
                />
                {form.options.length > 2 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      set({
                        options: form.options.filter((_, j) => j !== i),
                        picked: form.picked
                          .filter((k) => k !== KEYS[i])
                          .map((k) => (KEYS.indexOf(k) > i ? KEYS[KEYS.indexOf(k) - 1] : k)),
                      })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            {form.options.length < 8 && (
              <button type="button" className="link" onClick={() => set({ options: [...form.options, ''] })}>
                + Add option
              </button>
            )}
          </fieldset>
        )}
        {form.questionType === 'TRUE_FALSE' && (
          <label>
            Correct answer
            <select value={form.truth} onChange={(e) => set({ truth: e.target.value })}>
              <option value="true">True</option>
              <option value="false">False</option>
            </select>
          </label>
        )}
        {form.questionType === 'NUMERIC' && (
          <div className="form-row">
            <label>
              Correct answer
              <input
                required
                type="number"
                step="any"
                value={form.value}
                onChange={(e) => set({ value: e.target.value })}
              />
            </label>
            <label>
              Accept within ±
              <input
                type="number"
                step="any"
                min="0"
                value={form.tolerance}
                onChange={(e) => set({ tolerance: e.target.value })}
              />
            </label>
          </div>
        )}
        <div className="form-row">
          <label>
            Marks
            <input
              required
              type="number"
              min="0.25"
              max="100"
              step="0.25"
              value={form.marks}
              onChange={(e) => set({ marks: e.target.value })}
            />
          </label>
          <label>
            Minus for a wrong answer
            <input
              type="number"
              min="0"
              max="100"
              step="0.25"
              value={form.negativeMarks}
              onChange={(e) => set({ negativeMarks: e.target.value })}
            />
          </label>
          <label>
            Difficulty
            <select value={form.difficulty} onChange={(e) => set({ difficulty: e.target.value })}>
              {['EASY', 'MEDIUM', 'HARD'].map((d) => (
                <option key={d} value={d}>
                  {humanize(d)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Topic <small>(optional)</small>
          <input maxLength={120} value={form.topic} onChange={(e) => set({ topic: e.target.value })} />
        </label>
        <label>
          Explanation <small>(optional, for teachers)</small>
          <textarea maxLength={2000} value={form.explanation} onChange={(e) => set({ explanation: e.target.value })} />
        </label>
        <ErrorLine error={error} />
        <button className="primary" disabled={busy}>
          {busy ? 'Saving…' : editing ? 'Save question' : 'Add question'}
        </button>
      </form>
      {footer}
    </Modal>
  );
}

export function QuestionBank({ client, options }) {
  const subjects = options?.subjects ?? [];
  const [filters, setFilters] = useState({ subjectId: '', questionType: '', search: '', includeInactive: false });
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const query = new URLSearchParams({ page, limit: 20 });
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, String(value));
  const resource = useResource(client, `/exams/questions?${query}`, revision);
  const setFilter = (patch) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const saved = (message) => {
    setDialog(null);
    setNotice(message);
    setRevision((r) => r + 1);
  };
  return (
    <section className="panel">
      <div className="toolbar">
        <div className="filters">
          <select
            aria-label="Subject"
            value={filters.subjectId}
            onChange={(e) => setFilter({ subjectId: e.target.value })}
          >
            <option value="">All subjects</option>
            {toOptions(subjects).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Type"
            value={filters.questionType}
            onChange={(e) => setFilter({ questionType: e.target.value })}
          >
            <option value="">All types</option>
            {TYPES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input
            type="search"
            placeholder="Search text or topic"
            value={filters.search}
            onChange={(e) => setFilter({ search: e.target.value })}
          />
          <label className="checkbox">
            <input
              type="checkbox"
              checked={filters.includeInactive}
              onChange={(e) => setFilter({ includeInactive: e.target.checked })}
            />{' '}
            Show retired
          </label>
        </div>
        <button className="primary" disabled={subjects.length === 0} onClick={() => setDialog({})}>
          Add question
        </button>
      </div>
      {notice && <p className="notice">{notice}</p>}
      <Loaded resource={resource} what="questions">
        {(questions, meta) => (
          <>
            <Table
              columns={[
                {
                  key: 'text',
                  title: 'Question',
                  render: (v, r) => (
                    <span className="question-cell">
                      {v}
                      {r.topic && <small className="muted"> · {r.topic}</small>}
                    </span>
                  ),
                },
                { key: 'subjectName', title: 'Subject' },
                { key: 'questionType', title: 'Type', render: (v) => TYPE_LABEL[v] },
                { key: 'answer', title: 'Answer', render: (_, r) => answerText(r) },
                {
                  key: 'marks',
                  title: 'Marks',
                  render: (v, r) => `+${num(v)}${r.negativeMarks ? ` / −${num(r.negativeMarks)}` : ''}`,
                },
                { key: 'difficulty', title: 'Level', render: humanize },
                { key: 'usedIn', title: 'In tests' },
                { key: 'isActive', title: 'Status', render: (v) => <Badge value={v ? 'ACTIVE' : 'RETIRED'} /> },
              ]}
              rows={questions}
              empty="No questions yet. Add questions here, then build online tests from them."
              actions={(row) => <button onClick={() => setDialog({ question: row })}>Edit</button>}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {dialog && (
        <QuestionForm
          client={client}
          subjects={subjects}
          question={dialog.question}
          close={() => setDialog(null)}
          saved={saved}
          footer={dialog.question && <RetireToggle client={client} question={dialog.question} saved={saved} />}
        />
      )}
    </section>
  );
}

/** Retire or bring back a question (below the edit form). */
function RetireToggle({ client, question, saved }) {
  const action = useAction(saved);
  return (
    <div className="modal-footnote">
      <button
        className={question.isActive ? 'danger' : undefined}
        disabled={action.busy}
        onClick={() =>
          action.run(
            () =>
              client.call(`/exams/questions/${question.id}`, {
                method: 'PATCH',
                body: { version: question.version, isActive: !question.isActive },
              }),
            question.isActive ? 'Question retired; new tests cannot use it.' : 'Question is active again.',
          )
        }
      >
        {question.isActive ? 'Retire question' : 'Make active again'}
      </button>
      <ErrorLine error={action.error} />
    </div>
  );
}

/** The questions of one online paper: add from the bank (same subject), remove until a student starts. */
export function PaperQuestions({ client, exam, paper, close, changed }) {
  const [revision, setRevision] = useState(0);
  const [picked, setPicked] = useState([]);
  const [notice, setNotice] = useState('');
  const base = `/exams/${exam.id}/papers/${paper.id}/questions`;
  const current = useResource(client, base, revision);
  const bank = useResource(
    client,
    `/exams/questions?${new URLSearchParams({ subjectId: paper.subjectId, limit: 100 })}`,
    revision,
  );
  // The exam reloads when the dialog closes (reloading it now would remount this dialog).
  const dirty = useRef(false);
  const action = useAction((message) => {
    setPicked([]);
    setNotice(message);
    setRevision((r) => r + 1);
    dirty.current = true;
  });
  const closeAndRefresh = () => {
    close();
    if (dirty.current) changed();
  };
  const frozen = paper.attemptCount > 0 || !['DRAFT', 'MARKS_ENTRY'].includes(exam.status);
  return (
    <Modal title={`${paper.subjectName} online test`} close={closeAndRefresh} locked={action.busy} wide>
      <Loaded resource={current} what="test questions">
        {({ paper: p, questions }) => {
          const used = new Set(questions.map((q) => q.questionId));
          return (
            <div className="detail">
              <p className="muted-note">
                {questions.length} questions · {num(p.maxMarks)} marks · pass {num(p.passMarks)} · {p.durationMinutes}{' '}
                minutes · open {formatDateTime(p.opensAt)} – {formatDateTime(p.closesAt)}
                {frozen && ' · Questions are frozen.'}
              </p>
              {notice && <p className="notice">{notice}</p>}
              <ErrorLine error={action.error} />
              <Table
                columns={[
                  { key: 'position', title: '#' },
                  { key: 'text', title: 'Question', render: (v) => <span className="question-cell">{v}</span> },
                  { key: 'questionType', title: 'Type', render: (v) => TYPE_LABEL[v] },
                  { key: 'answer', title: 'Answer', render: (_, r) => answerText(r) },
                  {
                    key: 'marks',
                    title: 'Marks',
                    render: (v, r) => `+${num(v)}${r.negativeMarks ? ` / −${num(r.negativeMarks)}` : ''}`,
                  },
                ]}
                rows={questions}
                empty="No questions yet. Pick some from the bank below."
                actions={
                  frozen
                    ? undefined
                    : (row) => (
                        <button
                          className="danger"
                          disabled={action.busy}
                          onClick={() =>
                            action.run(
                              () => client.call(`${base}/${row.id}`, { method: 'DELETE' }),
                              'Question removed.',
                            )
                          }
                        >
                          Remove
                        </button>
                      )
                }
              />
              {!frozen && (
                <>
                  <h4>Add from the {paper.subjectName} bank</h4>
                  <Loaded resource={bank} what="bank questions">
                    {(rows) => {
                      const available = rows.filter((q) => !used.has(q.id));
                      return available.length === 0 ? (
                        <p className="empty">
                          Every active {paper.subjectName} question is already in this test. Add more in the Question
                          bank tab.
                        </p>
                      ) : (
                        <>
                          <ul className="pick-list">
                            {available.map((q) => (
                              <li key={q.id}>
                                <label className="checkbox">
                                  <input
                                    type="checkbox"
                                    checked={picked.includes(q.id)}
                                    onChange={(e) =>
                                      setPicked((all) =>
                                        e.target.checked ? [...all, q.id] : all.filter((id) => id !== q.id),
                                      )
                                    }
                                  />{' '}
                                  {q.text}
                                  <small className="muted">
                                    {' '}
                                    · {TYPE_LABEL[q.questionType]} · +{num(q.marks)}
                                  </small>
                                </label>
                              </li>
                            ))}
                          </ul>
                          <button
                            className="primary"
                            disabled={action.busy || picked.length === 0}
                            onClick={() =>
                              action.run(async () => {
                                const { data } = await client.call(base, {
                                  method: 'POST',
                                  body: { questionIds: picked },
                                });
                                return `Added ${data.added} ${data.added === 1 ? 'question' : 'questions'}.`;
                              })
                            }
                          >
                            Add {picked.length || ''} selected
                          </button>
                        </>
                      );
                    }}
                  </Loaded>
                </>
              )}
            </div>
          );
        }}
      </Loaded>
    </Modal>
  );
}

/** Who has started, finished or timed out. Scores are visible to staff before publication. */
export function PaperAttempts({ client, exam, paper, close }) {
  const resource = useResource(client, `/exams/${exam.id}/papers/${paper.id}/attempts`);
  return (
    <Modal title={`${paper.subjectName} attempts`} close={close} wide>
      <Loaded resource={resource} what="attempts">
        {({ attempts }) => (
          <Table
            columns={[
              {
                key: 'studentName',
                title: 'Student',
                render: (v, r) => (
                  <>
                    {v} <small className="muted">{r.studentCode}</small>
                  </>
                ),
              },
              { key: 'startedAt', title: 'Started', render: formatDateTime },
              {
                key: 'status',
                title: 'Status',
                render: (v, r) =>
                  v === 'SUBMITTED' ? (
                    <Badge value={r.autoSubmitted ? 'TIMED_OUT' : 'SUBMITTED'} />
                  ) : (
                    <Badge value="IN_PROGRESS" />
                  ),
              },
              { key: 'answered', title: 'Answered' },
              {
                key: 'score',
                title: 'Score',
                render: (v, r) =>
                  v == null ? '—' : `${num(v)} (${r.correctCount} right, ${r.wrongCount} wrong, ${r.unanswered} blank)`,
              },
            ]}
            rows={attempts}
            empty={`Nobody has started yet. The test opens ${formatDate(paper.opensAt)}.`}
          />
        )}
      </Loaded>
    </Modal>
  );
}
