import React, { useCallback, useEffect, useRef, useState } from 'react';

import { createSession, request } from '../api.js';
import { formatDate, humanize } from '../format.js';
import { LogoMark } from '../icons.jsx';
import { ErrorLine, Facts } from '../ui.jsx';
import { formatDateTime } from './online-tests.jsx';
import { StudentApp } from './student-app.jsx';

// Student sign-in on /student (and the older /exam link): a student signs in (portal "student"), picks the
// institute, and uses the student app (student-app.jsx). This file also holds the online test screens: the
// test list, taking a test against the server's deadline with every answer saved as they go, and published
// results. The server decides the deadline and grades the test; this page only counts down.

const OUTCOME_LABEL = { PASS: 'Pass', FAIL: 'Fail', ABSENT: 'Absent' };
const num = (v) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, ''));
const STUDENT_ROLE = 'STUDENT';

function Brand({ children }) {
  return (
    <header className="public-brand">
      <LogoMark size={36} />
      <div>
        <strong>Student app</strong>
        <small>{children ?? 'Student sign-in'}</small>
      </div>
    </header>
  );
}

function StudentSignIn({ onSignIn, institute }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const { email, password } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const { data } = await request('/auth/login', { method: 'POST', body: { email, password, portal: 'student' } });
      onSignIn(data);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }
  return (
    <main className="public-results student-exam">
      <Brand>{institute ? institute.name : undefined}</Brand>
      <section className="panel">
        <form className="editor" onSubmit={submit}>
          <div className="form-intro">
            <h2>Hi! Sign in to your student app</h2>
            <p>Homework, tests, results, timetable and fees{institute ? ` at ${institute.name}` : ''}.</p>
          </div>
          <label>
            Email
            <input type="email" name="email" autoComplete="username" required maxLength={254} />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              minLength={8}
              maxLength={128}
            />
          </label>
          <ErrorLine error={error} />
          <button className="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="help">
            First time? Open the invitation link your school or coaching sent you, set a password, then sign in here.
          </p>
        </form>
      </section>
    </main>
  );
}

/** Seconds left on the server's clock: the offset between server and browser time is measured once. */
function useCountdown(deadlineAt, serverNow) {
  const offset = useRef(0);
  useEffect(() => {
    if (serverNow) offset.current = new Date(serverNow).getTime() - Date.now();
  }, [serverNow]);
  const left = () => Math.max(0, Math.floor((new Date(deadlineAt).getTime() - (Date.now() + offset.current)) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    const timer = setInterval(() => setSeconds(left()), 1000);
    return () => clearInterval(timer);
  }, [deadlineAt, serverNow]);
  return seconds;
}

const clock = (seconds) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`;
};

export function QuestionInput({ question, value, disabled, onAnswer }) {
  switch (question.questionType) {
    case 'SINGLE':
      return (
        <div className="choices">
          {question.options.map((o) => (
            <label key={o.key} className={'choice' + (value?.key === o.key ? ' picked' : '')}>
              <input
                type="radio"
                name={question.id}
                disabled={disabled}
                checked={value?.key === o.key}
                onChange={() => onAnswer({ key: o.key })}
              />
              <span className="option-key">{o.key}</span> {o.text}
            </label>
          ))}
        </div>
      );
    case 'MULTIPLE': {
      const keys = value?.keys ?? [];
      return (
        <div className="choices">
          {question.options.map((o) => (
            <label key={o.key} className={'choice' + (keys.includes(o.key) ? ' picked' : '')}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={keys.includes(o.key)}
                onChange={(e) => {
                  const next = e.target.checked ? [...keys, o.key] : keys.filter((k) => k !== o.key);
                  onAnswer(next.length ? { keys: next } : null);
                }}
              />
              <span className="option-key">{o.key}</span> {o.text}
            </label>
          ))}
          <small className="muted">Choose every correct option; partly right counts as wrong.</small>
        </div>
      );
    }
    case 'TRUE_FALSE':
      return (
        <div className="choices inline">
          {[true, false].map((v) => (
            <label key={String(v)} className={'choice' + (value?.value === v ? ' picked' : '')}>
              <input
                type="radio"
                name={question.id}
                disabled={disabled}
                checked={value?.value === v}
                onChange={() => onAnswer({ value: v })}
              />
              {v ? 'True' : 'False'}
            </label>
          ))}
        </div>
      );
    default:
      return <NumericAnswer key={question.id} initial={value?.value} disabled={disabled} onAnswer={onAnswer} />;
  }
}

/** Numeric answers save when the field loses focus (not on every keystroke). */
function NumericAnswer({ initial, disabled, onAnswer }) {
  const [text, setText] = useState(initial == null ? '' : String(initial));
  return (
    <input
      className="numeric-answer"
      type="number"
      step="any"
      inputMode="decimal"
      aria-label="Your answer"
      disabled={disabled}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onAnswer(text === '' ? null : { value: text })}
    />
  );
}

export function TakeTest({ client, attempt: initial, done }) {
  const [attempt, setAttempt] = useState(initial);
  const [answers, setAnswers] = useState(() =>
    Object.fromEntries((initial.questions ?? []).map((q) => [q.id, q.answer])),
  );
  const [saving, setSaving] = useState({});
  const [error, setError] = useState('');
  const [current, setCurrent] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const seconds = useCountdown(attempt.deadlineAt, attempt.serverNow);
  const finished = attempt.status !== 'IN_PROGRESS';

  const submit = useCallback(
    async (auto = false) => {
      if (submitting) return;
      if (!auto && !window.confirm('Submit the test? You cannot change answers afterwards.')) return;
      setSubmitting(true);
      setError('');
      try {
        const { data } = await client.raw(`/student/exams/attempts/${attempt.id}/submit`, { method: 'POST' });
        setAttempt(data);
      } catch (failure) {
        setError(failure.message);
      } finally {
        setSubmitting(false);
      }
    },
    [client, attempt.id, submitting],
  );

  // Time up: ask the server to close it (it grades what was saved before the deadline).
  useEffect(() => {
    if (!finished && seconds === 0) submit(true);
  }, [finished, seconds, submit]);

  async function answer(question, value) {
    setAnswers((all) => ({ ...all, [question.id]: value }));
    setSaving((all) => ({ ...all, [question.id]: 'saving' }));
    setError('');
    try {
      await client.raw(`/student/exams/attempts/${attempt.id}/answers`, {
        method: 'PUT',
        body: { paperQuestionId: question.id, answer: value },
      });
      setSaving((all) => ({ ...all, [question.id]: 'saved' }));
    } catch (failure) {
      setSaving((all) => ({ ...all, [question.id]: 'failed' }));
      setError(failure.message);
      if (failure.code === 'IMMUTABLE_RECORD') submit(true);
    }
  }

  if (finished) {
    return (
      <section className="panel test-done">
        <h2>{attempt.autoSubmitted ? 'Time is up' : 'Test submitted'}</h2>
        <p>
          {attempt.examName} · {attempt.subjectName}. Your answers were saved and will be marked. Your score appears
          under Results once the institute publishes them.
        </p>
        <button className="primary" onClick={done}>
          Back to my tests
        </button>
      </section>
    );
  }

  const questions = attempt.questions;
  const q = questions[current];
  const answered = questions.filter((x) => answers[x.id] != null).length;
  return (
    <div className="take-test">
      <div className={'test-bar' + (seconds <= 60 ? ' urgent' : '')}>
        <div>
          <strong>{attempt.subjectName}</strong>
          <small>{attempt.examName}</small>
        </div>
        <span className="timer" role="timer" aria-live="off">
          {clock(seconds)}
        </span>
        <span className="muted">
          {answered} / {questions.length} answered
        </span>
        <button className="primary" disabled={submitting} onClick={() => submit(false)}>
          {submitting ? 'Submitting…' : 'Submit'}
        </button>
      </div>
      <ErrorLine error={error} />
      <div className="test-body">
        <nav className="question-nav" aria-label="Questions">
          {questions.map((x, i) => (
            <button
              key={x.id}
              className={(i === current ? 'active ' : '') + (answers[x.id] != null ? 'answered' : '')}
              onClick={() => setCurrent(i)}
              aria-label={`Question ${x.number}${answers[x.id] != null ? ', answered' : ''}`}
            >
              {x.number}
            </button>
          ))}
        </nav>
        <article className="panel question-card">
          <header>
            <span>
              Question {q.number} of {questions.length}
            </span>
            <small>
              +{num(q.marks)}
              {q.negativeMarks ? ` · −${num(q.negativeMarks)} if wrong` : ''}
            </small>
          </header>
          <p className="question-text">{q.text}</p>
          <QuestionInput question={q} value={answers[q.id]} disabled={submitting} onAnswer={(v) => answer(q, v)} />
          <footer>
            <small className="muted">
              {saving[q.id] === 'saving'
                ? 'Saving…'
                : saving[q.id] === 'saved'
                  ? 'Saved'
                  : saving[q.id] === 'failed'
                    ? 'Not saved'
                    : ''}
            </small>
            <div>
              {answers[q.id] != null && (
                <button className="link" disabled={submitting} onClick={() => answer(q, null)}>
                  Clear answer
                </button>
              )}
              <button disabled={current === 0} onClick={() => setCurrent((c) => c - 1)}>
                ← Previous
              </button>
              <button disabled={current === questions.length - 1} onClick={() => setCurrent((c) => c + 1)}>
                Next →
              </button>
            </div>
          </footer>
        </article>
      </div>
    </div>
  );
}

export function TestList({ client, open, onMarksheet }) {
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    Promise.all([client.raw('/student/exams/tests'), client.raw('/student/exams/results')])
      .then(([tests, results]) => setState({ tests: tests.data, results: results.data }))
      .catch((failure) => setState({ error: failure.message }));
  }, [client]);
  useEffect(load, [load]);

  async function start(test) {
    if (
      !test.attemptId &&
      !window.confirm(`Start ${test.subjectName}? The ${test.durationMinutes}-minute timer starts now.`)
    ) {
      return;
    }
    setBusy(test.paperId);
    setError('');
    try {
      const { data } = await client.raw(`/student/exams/papers/${test.paperId}/attempt`, { method: 'POST' });
      open(data);
    } catch (failure) {
      setError(failure.message);
      load();
    } finally {
      setBusy(null);
    }
  }

  if (state.loading) return <p className="empty">Loading…</p>;
  if (state.error) return <ErrorLine error={state.error} />;
  const now = Date.now();
  return (
    <>
      <section className="panel">
        <h2>
          Tests{' '}
          <small className="muted">
            {state.tests.student.fullName} · {state.tests.student.studentCode}
          </small>
        </h2>
        <ErrorLine error={error} />
        {state.tests.tests.length === 0 ? (
          <p className="empty">No online tests are open for you right now.</p>
        ) : (
          <ul className="test-list">
            {state.tests.tests.map((t) => {
              const opens = new Date(t.opensAt).getTime();
              const closes = new Date(t.closesAt).getTime();
              const submitted = t.attemptStatus === 'SUBMITTED';
              const running = t.attemptStatus === 'IN_PROGRESS';
              const canOpen = !submitted && (running || (now >= opens && now < closes));
              return (
                <li key={t.paperId}>
                  <div>
                    <strong>{t.subjectName}</strong>
                    <small>
                      {t.examName} · {t.questionCount} questions · {num(t.maxMarks)} marks · {t.durationMinutes} min
                    </small>
                    <small>
                      Open {formatDateTime(t.opensAt)} – {formatDateTime(t.closesAt)}
                    </small>
                  </div>
                  {submitted ? (
                    <span className="badge">Submitted</span>
                  ) : (
                    <button className="primary" disabled={!canOpen || busy === t.paperId} onClick={() => start(t)}>
                      {running ? 'Resume' : now < opens ? 'Not open yet' : now >= closes ? 'Closed' : 'Start'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="panel">
        <h2>Results</h2>
        {state.results.length === 0 ? (
          <p className="empty">No published results yet.</p>
        ) : (
          state.results.map((r) => (
            <article key={r.examId} className="marksheet public">
              <header>
                <div>
                  <strong>{r.examName}</strong>
                  <small>
                    {humanize(r.examType)} · {formatDate(r.startsOn)}
                  </small>
                </div>
                <div className="statement-meta">
                  <span>{OUTCOME_LABEL[r.outcome]}</span>
                  <small>Published {formatDate(r.publishedAt)}</small>
                </div>
              </header>
              <Facts
                items={[
                  ['Total', `${num(r.totalMarks)} / ${num(r.maxTotal)}`],
                  ['Percentage', `${num(r.percentage)}%`],
                  ['Grade', r.grade ?? '—'],
                  ['Rank', r.rank ?? '—'],
                ]}
              />
              <table>
                <thead>
                  <tr>
                    <th>Subject</th>
                    <th>Max</th>
                    <th>Obtained</th>
                    <th>Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {r.subjects.map((s) => (
                    <tr key={s.subject}>
                      <td>{s.subject}</td>
                      <td>{num(s.maxMarks)}</td>
                      <td className={s.passed ? undefined : 'failed'}>{s.absent ? 'Absent' : num(s.marks)}</td>
                      <td>{s.grade ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small className="muted-note">Verification code {r.verificationCode}</small>
              {onMarksheet && (
                <button className="sa-wide" onClick={() => onMarksheet(r.examId)}>
                  Download marksheet (PDF)
                </button>
              )}
            </article>
          ))
        )}
      </section>
    </>
  );
}

export function StudentExam({ institute = null }) {
  const [client, setClient] = useState(null);
  const [instituteId, setInstituteId] = useState(null);
  // On an institute's own address (/<web-address>/student) only that institute is offered.
  const studentOf = (session) =>
    session.memberships.filter(
      (m) =>
        m.member_status === 'ACTIVE' &&
        m.role_code === STUDENT_ROLE &&
        (!institute || m.institute_code === institute.code),
    );

  if (!client) {
    return (
      <StudentSignIn
        institute={institute}
        onSignIn={(data) => {
          const session = createSession(data, (next) => !next && setClient(null));
          const mine = studentOf(session);
          if (mine.length === 1) {
            session.selectInstitute(mine[0].institute_id);
            setInstituteId(mine[0].institute_id);
          }
          setClient(session);
        }}
      />
    );
  }
  const mine = studentOf(client);
  const membership = mine.find((m) => m.institute_id === instituteId);
  return (
    <main className="public-results student-exam">
      <div className="student-head">
        <Brand>{membership?.institute_name ?? 'Choose your institute'}</Brand>
        <button onClick={() => client.logout()}>Sign out</button>
      </div>
      {!membership ? (
        <section className="panel">
          {mine.length === 0 ? (
            <p className="empty">
              {institute
                ? `This account is not a student of ${institute.name}. Sign in with the email your school or coaching gave.`
                : 'This account is not a student of any institute. Staff sign in on the main page.'}
            </p>
          ) : (
            <ul className="picker">
              {mine.map((m) => (
                <li key={m.institute_id}>
                  <button
                    onClick={() => {
                      client.selectInstitute(m.institute_id);
                      setInstituteId(m.institute_id);
                    }}
                  >
                    <strong>{m.institute_name}</strong>
                    <small>{m.institute_code}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <StudentApp key={membership.institute_id} client={client} />
      )}
    </main>
  );
}
