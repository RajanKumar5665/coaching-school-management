import React, { useCallback, useEffect, useState } from 'react';

import { formatDate, formatPaise, humanize } from '../format.js';
import { Icon } from '../icons.jsx';
import { FeeDocument, PrintButton } from '../fee-document.jsx';
import { ErrorLine, Facts, Modal } from '../ui.jsx';
import { formatDateTime } from './online-tests.jsx';
import { QuestionInput, TakeTest, TestList } from './student-exam.jsx';

// Student application (Phase 9), phone first: home with today's periods and the notification bell,
// homework hand-in, online tests and results, AI practice quizzes, fees (pay online where the institute has
// it), and a "More" menu with timetable, attendance, calendar, notices, certificates and the ID card.
// Every call goes to /api/v1/student/*, which works on the signed-in student's own record only.

const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const num = (v) => (v == null ? '—' : Number.isInteger(Number(v)) ? String(Number(v)) : Number(v).toFixed(2));

/** GET a student endpoint; returns { data, error, loading, reload }. */
function useStudent(client, path) {
  const [state, setState] = useState({ loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!path) return undefined;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    client
      .raw(path)
      .then((payload) => live && setState({ data: payload.data, meta: payload.meta }))
      .catch((error) => live && setState({ error }));
    return () => {
      live = false;
    };
  }, [client, path, revision]);
  return { ...state, reload: useCallback(() => setRevision((r) => r + 1), []) };
}

function Show({ resource, what, children }) {
  if (resource.error) return <ErrorLine error={resource.error} />;
  if (resource.data === undefined) return <p className="empty">Loading {what}…</p>;
  return children(resource.data, resource.meta);
}

/** Opens a PDF from the API in a new tab (the tab opens first so pop-up blockers allow it). */
async function openPdf(client, path, setError) {
  const tab = window.open('', '_blank');
  try {
    const blob = await client.raw(path, { binary: true });
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (failure) {
    tab?.close();
    setError(failure.message);
  }
}

function Screen({ title, back, children, action }) {
  return (
    <section className="sa-screen">
      <header className="sa-screen-head">
        {back && (
          <button className="link" onClick={back} aria-label="Back">
            ←
          </button>
        )}
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

// Home and notifications ---------------------------------------------------------------------------

function Home({ home, go }) {
  const { student, features } = home;
  return (
    <Screen
      title={`Hi, ${student.fullName.split(' ')[0]}`}
      action={
        <button
          className="sa-bell"
          onClick={() => go('notifications')}
          aria-label={`Notifications, ${home.unread} unread`}
        >
          <Icon name="bell" />
          {home.unread > 0 && <span className="sa-dot">{home.unread > 99 ? '99+' : home.unread}</span>}
        </button>
      }
    >
      <p className="muted sa-sub">
        {student.classLabel ?? '—'} · {student.studentCode}
      </p>
      {!features.active && (
        <p className="sa-note">
          Your record is {humanize(student.status).toLowerCase()}. You can still see results, fees and certificates.
        </p>
      )}
      <div className="sa-cards">
        {features.tests && (
          <button className="sa-card" onClick={() => go('tests')}>
            <strong>{home.openTests}</strong>
            <small>open test{home.openTests === 1 ? '' : 's'}</small>
          </button>
        )}
        {home.fees && (
          <button className={'sa-card' + (home.fees.overduePaise > 0 ? ' warn' : '')} onClick={() => go('fees')}>
            <strong>{formatPaise(home.fees.outstandingPaise)}</strong>
            <small>{home.fees.overduePaise > 0 ? `${formatPaise(home.fees.overduePaise)} overdue` : 'fees due'}</small>
          </button>
        )}
      </div>
      {features.timetable && (
        <div className="sa-block">
          <h3>Today</h3>
          {home.periodsToday.length === 0 ? (
            <p className="empty">No periods today.</p>
          ) : (
            <ul className="sa-list">
              {home.periodsToday.map((p) => (
                <li key={p.id}>
                  <span className="sa-time">
                    {p.startsAt}–{p.endsAt}
                  </span>
                  <div>
                    <strong>{p.subjectName}</strong>
                    <small>{[p.teacherName, p.room].filter(Boolean).join(' · ') || p.groupName}</small>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="sa-block">
        <h3>Latest</h3>
        <FeedList items={home.latest} go={go} />
        {home.latest.length > 0 && (
          <button className="link" onClick={() => go('notifications')}>
            See all notifications
          </button>
        )}
      </div>
    </Screen>
  );
}

function FeedList({ items, go }) {
  if (!items.length) return <p className="empty">Nothing new.</p>;
  return (
    <ul className="sa-feed">
      {items.map((n) => (
        <li key={n.id} className={n.unread ? 'unread' : undefined}>
          <button onClick={() => go(n.link.screen)}>
            <strong>
              {n.pinned && <span className="badge">Pinned</span>} {n.title}
            </strong>
            {n.body && <span className="sa-body">{n.body}</span>}
            <small>
              {n.from ? `${n.from} · ` : ''}
              {formatDateTime(n.at)}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Notifications({ client, back, go, onSeen }) {
  const feed = useStudent(client, '/student/notifications');
  const unread = feed.data?.unread ?? 0;
  useEffect(() => {
    if (unread > 0) client.raw('/student/notifications/seen', { method: 'POST' }).then(onSeen, () => {});
  }, [client, unread, onSeen]);
  return (
    <Screen title="Notifications" back={back}>
      <Show resource={feed} what="notifications">
        {(data) => <FeedList items={data.items} go={go} />}
      </Show>
    </Screen>
  );
}

// Homework -----------------------------------------------------------------------------------------

const HW_STATE = {
  PENDING: 'To do',
  MISSING: 'Missed',
  SUBMITTED: 'Handed in',
  REVIEWED: 'Checked',
  RETURNED: 'Redo',
};

function HomeworkList({ client, open }) {
  const [due, setDue] = useState('UPCOMING');
  const list = useStudent(client, `/student/homework?due=${due}&limit=50`);
  return (
    <Screen title="Homework">
      <div className="sa-segment" role="tablist">
        {[
          ['UPCOMING', 'Upcoming'],
          ['PAST', 'Past'],
        ].map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={due === key}
            className={due === key ? 'active' : ''}
            onClick={() => setDue(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <Show resource={list} what="homework">
        {(items) =>
          items.length === 0 ? (
            <p className="empty">{due === 'UPCOMING' ? 'No homework due. Enjoy!' : 'No past homework.'}</p>
          ) : (
            <ul className="sa-feed">
              {items.map((h) => (
                <li key={h.id}>
                  <button onClick={() => open(h.id)}>
                    <strong>{h.title}</strong>
                    <small>
                      {h.subjectName} · due {formatDateTime(h.dueAt)}
                    </small>
                    <span className={'badge ' + h.myState.toLowerCase()}>
                      {HW_STATE[h.myState] ?? humanize(h.myState)}
                      {h.myState === 'REVIEWED' && h.marks != null
                        ? ` · ${num(h.marks)}${h.maxMarks ? `/${num(h.maxMarks)}` : ''}`
                        : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Show>
    </Screen>
  );
}

function HomeworkDetail({ client, id, back }) {
  const hw = useStudent(client, `/student/homework/${id}`);
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState(null);
  const data = view ?? hw.data;
  const text = answer ?? data?.submission?.answerText ?? '';

  async function act(fn) {
    setBusy(true);
    setError('');
    try {
      const { data: next } = await fn();
      setView(next);
      setAnswer(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  const handIn = (event) => {
    event.preventDefault();
    act(() =>
      client.raw(`/student/homework/${id}/submission`, {
        method: 'PUT',
        body: { answerText: text, ...(data.submission && { version: data.submission.version }) },
      }),
    );
  };
  const attach = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    act(() => client.raw(`/student/homework/${id}/submission/files`, { method: 'POST', body: form }));
  };
  const download = async (fileId) => {
    setError('');
    try {
      const { data: link } = await client.raw(`/student/homework/${id}/files/${fileId}/download`);
      window.open(link.url, '_blank', 'noopener');
    } catch (failure) {
      setError(failure.message);
    }
  };

  return (
    <Screen title="Homework" back={back}>
      <Show resource={{ ...hw, data }} what="homework">
        {(h) => {
          const sub = h.submission;
          return (
            <>
              <div className="sa-block">
                <h3>{h.title}</h3>
                <p className="muted">
                  {h.subjectName} · {humanize(h.kind)} · due {formatDateTime(h.dueAt)}
                  {h.maxMarks ? ` · ${num(h.maxMarks)} marks` : ''}
                </p>
                {h.instructions && <p className="sa-pre">{h.instructions}</p>}
                {h.attachments.length > 0 && (
                  <ul className="sa-files">
                    {h.attachments.map((f) => (
                      <li key={f.id}>
                        <button className="link" onClick={() => download(f.id)}>
                          {f.fileName}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {sub && (
                <div className="sa-block">
                  <h3>
                    Your work{' '}
                    <span className={'badge ' + sub.status.toLowerCase()}>
                      {HW_STATE[sub.status] ?? humanize(sub.status)}
                    </span>
                  </h3>
                  <small className="muted">
                    Handed in {formatDateTime(sub.submittedAt)}
                    {sub.isLate ? ' · late' : ''}
                  </small>
                  {sub.status !== 'SUBMITTED' && (
                    <Facts
                      items={[
                        [
                          'Marks',
                          sub.marks == null ? '—' : `${num(sub.marks)}${h.maxMarks ? ` / ${num(h.maxMarks)}` : ''}`,
                        ],
                        ['Feedback', sub.feedback || '—'],
                      ]}
                    />
                  )}
                  {sub.files.length > 0 && (
                    <ul className="sa-files">
                      {sub.files.map((f) => (
                        <li key={f.id}>
                          <button className="link" onClick={() => download(f.id)}>
                            {f.fileName}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <ErrorLine error={error} />
              {h.canSubmit ? (
                <form className="editor sa-block" onSubmit={handIn}>
                  <label>
                    {sub ? 'Your answer' : 'Write your answer (or attach files after handing in)'}
                    <textarea rows={5} maxLength={5000} value={text} onChange={(e) => setAnswer(e.target.value)} />
                  </label>
                  <button className="primary" disabled={busy}>
                    {busy
                      ? 'Saving…'
                      : sub
                        ? sub.status === 'RETURNED'
                          ? 'Hand in again'
                          : 'Update my work'
                        : 'Hand in'}
                  </button>
                  {sub && (
                    <label className="sa-upload">
                      <input
                        type="file"
                        accept="application/pdf,image/jpeg,image/png,image/webp"
                        disabled={busy}
                        onChange={attach}
                      />
                      <span>+ Attach a photo or PDF</span>
                    </label>
                  )}
                </form>
              ) : (
                !sub && <p className="sa-note">The deadline has passed; this homework no longer accepts work.</p>
              )}
            </>
          );
        }}
      </Show>
    </Screen>
  );
}

// Tests, results and practice ----------------------------------------------------------------------

function Tests({ client, features, openPractice }) {
  const [attempt, setAttempt] = useState(null);
  const [error, setError] = useState('');
  if (attempt) return <TakeTest client={client} attempt={attempt} done={() => setAttempt(null)} />;
  return (
    <Screen title="Tests and results">
      <ErrorLine error={error} />
      <TestList
        client={client}
        open={setAttempt}
        onMarksheet={
          features.marksheetPdf
            ? (examId) => openPdf(client, `/student/exams/results/${examId}/marksheet`, setError)
            : null
        }
      />
      {features.aiPractice && (
        <section className="panel sa-practice-link">
          <div>
            <strong>Practice from your notes</strong>
            <small>Upload a PDF of your notes and get a quick quiz. Practice scores are not marks.</small>
          </div>
          <button className="primary" onClick={openPractice}>
            Practice
          </button>
        </section>
      )}
    </Screen>
  );
}

const TYPES = [
  ['SINGLE', 'Single choice'],
  ['MULTIPLE', 'Multiple choice'],
  ['TRUE_FALSE', 'True / false'],
  ['NUMERIC', 'Numeric'],
];

function Practice({ client, back }) {
  const list = useStudent(client, '/student/practice?limit=20');
  const [quiz, setQuiz] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function create(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const types = form.getAll('type');
    form.delete('type');
    form.set('questionTypes', (types.length ? types : ['SINGLE']).join(','));
    setBusy(true);
    setError('');
    try {
      const { data } = await client.raw('/student/practice', { method: 'POST', body: form });
      setQuiz(data);
      list.reload();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  async function openQuiz(id) {
    setError('');
    try {
      setQuiz((await client.raw(`/student/practice/${id}`)).data);
    } catch (failure) {
      setError(failure.message);
    }
  }

  if (quiz) return <PracticeQuiz client={client} quiz={quiz} setQuiz={setQuiz} back={() => setQuiz(null)} />;
  const usage = list.data?.usage;
  const left = usage ? Math.max(0, usage.limit - usage.used) : null;
  return (
    <Screen title="Practice quizzes" back={back}>
      <form className="editor sa-block" onSubmit={create}>
        <label>
          Your notes (PDF)
          <input type="file" name="file" accept="application/pdf" required />
        </label>
        <label>
          Questions
          <select name="count" defaultValue="10">
            {[5, 10, 15, 20].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <fieldset className="sa-checks">
          <legend>Question types</legend>
          {TYPES.map(([value, label]) => (
            <label key={value}>
              <input
                type="checkbox"
                name="type"
                value={value}
                defaultChecked={value === 'SINGLE' || value === 'TRUE_FALSE'}
              />{' '}
              {label}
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
          Focus on (optional)
          <input name="focus" maxLength={300} placeholder="e.g. photosynthesis" />
        </label>
        <ErrorLine error={error} />
        <button className="primary" disabled={busy || left === 0}>
          {busy ? 'Making your quiz… (up to a minute)' : 'Make a quiz'}
        </button>
        {usage && (
          <small className="muted">
            {left} of {usage.limit} quizzes left today.
          </small>
        )}
      </form>
      <Show resource={list} what="quizzes">
        {(data) =>
          data.items.length > 0 && (
            <ul className="sa-feed">
              {data.items.map((g) => (
                <li key={g.id}>
                  <button
                    onClick={() => (g.status === 'SUCCEEDED' ? openQuiz(g.id) : null)}
                    disabled={g.status !== 'SUCCEEDED'}
                  >
                    <strong>{g.title || g.fileName}</strong>
                    <small>
                      {formatDateTime(g.createdAt)} ·{' '}
                      {g.status !== 'SUCCEEDED'
                        ? 'No quiz could be made'
                        : g.submittedAt
                          ? `Score ${g.score} / ${g.maxScore}`
                          : `${g.questionCount} questions · not done yet`}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Show>
    </Screen>
  );
}

function PracticeQuiz({ client, quiz, setQuiz, back }) {
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = Boolean(quiz.submittedAt);

  async function submit() {
    const missing = quiz.questions.filter((q) => answers[q.index] == null).length;
    if (missing && !window.confirm(`${missing} question(s) unanswered. Check the quiz anyway?`)) return;
    setBusy(true);
    setError('');
    try {
      const body = { answers: quiz.questions.map((q) => ({ index: q.index, answer: answers[q.index] ?? null })) };
      setQuiz((await client.raw(`/student/practice/${quiz.id}/submit`, { method: 'POST', body })).data);
      window.scrollTo(0, 0);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title={quiz.title || 'Practice quiz'} back={back}>
      {done && (
        <div className="sa-score">
          <strong>
            {quiz.score} / {quiz.maxScore}
          </strong>
          <small>Practice only — this is not a mark.</small>
        </div>
      )}
      {quiz.questions.map((q) => (
        <article key={q.index} className={'panel question-card' + (done ? ` verdict-${q.verdict.toLowerCase()}` : '')}>
          <header>
            <span>Question {q.index + 1}</span>
            {done && <span className={'badge ' + q.verdict.toLowerCase()}>{humanize(q.verdict)}</span>}
          </header>
          <p className="question-text">{q.text}</p>
          <QuestionInput
            question={{ ...q, id: `p${q.index}` }}
            value={done ? q.yourAnswer : answers[q.index]}
            disabled={done || busy}
            onAnswer={(v) => setAnswers((all) => ({ ...all, [q.index]: v }))}
          />
          {done && (
            <p className="sa-explain">
              <strong>Answer: {answerText(q)}</strong>
              {q.explanation && <span> {q.explanation}</span>}
            </p>
          )}
        </article>
      ))}
      <ErrorLine error={error} />
      {!done && (
        <button className="primary sa-wide" disabled={busy} onClick={submit}>
          {busy ? 'Checking…' : 'Check my answers'}
        </button>
      )}
    </Screen>
  );
}

const answerText = (q) => {
  const a = q.correctAnswer;
  if (!a) return '—';
  if (a.key) return a.key;
  if (a.keys) return a.keys.join(', ');
  if (typeof a.value === 'boolean') return a.value ? 'True' : 'False';
  return a.tolerance ? `${a.value} (± ${a.tolerance})` : String(a.value);
};

// Fees ---------------------------------------------------------------------------------------------

let razorpayLoading;
const loadRazorpay = () =>
  (razorpayLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(window.Razorpay);
    script.onerror = () => {
      razorpayLoading = undefined;
      reject(new Error('Could not load the payment window. Check your connection.'));
    };
    document.head.append(script);
  }));

function Fees({ client, student }) {
  const fees = useStudent(client, '/student/fees');
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function showReceipt(id) {
    setError('');
    try {
      setReceipt((await client.raw(`/student/fees/receipts/${id}`)).data);
    } catch (failure) {
      setError(failure.message);
    }
  }
  async function pay(invoice) {
    setBusy(invoice.id);
    setError('');
    setNotice('');
    try {
      const [{ data }, Razorpay] = await Promise.all([
        client.raw(`/student/fees/invoices/${invoice.id}/pay`, { method: 'POST', body: {} }),
        loadRazorpay(),
      ]);
      const { checkout, order } = data;
      new Razorpay({
        key: checkout.keyId,
        order_id: checkout.orderId,
        amount: checkout.amountPaise,
        currency: checkout.currency,
        name: checkout.name,
        description: checkout.description,
        prefill: { name: student.fullName, email: student.email ?? undefined, contact: student.phone ?? undefined },
        handler: async (result) => {
          try {
            await client.raw(`/student/fees/orders/${order.id}/verify`, {
              method: 'POST',
              body: {
                razorpayOrderId: result.razorpay_order_id,
                razorpayPaymentId: result.razorpay_payment_id,
                razorpaySignature: result.razorpay_signature,
              },
            });
            setNotice('Payment received. Your receipt is below.');
          } catch (failure) {
            setError(
              `${failure.message} If money was taken, it is matched automatically; check again in a few minutes.`,
            );
          }
          fees.reload();
        },
        modal: { ondismiss: () => setBusy(null) },
      }).open();
    } catch (failure) {
      setError(failure.message);
      setBusy(null);
    }
  }

  return (
    <Screen title="Fees">
      <ErrorLine error={error} />
      {notice && <p className="sa-note ok">{notice}</p>}
      <Show resource={fees} what="fees">
        {(f) => (
          <>
            <div className="sa-cards">
              <div className={'sa-card' + (Number(f.totals.overduePaise) > 0 ? ' warn' : '')}>
                <strong>{formatPaise(f.totals.outstandingPaise)}</strong>
                <small>
                  to pay{Number(f.totals.overduePaise) > 0 ? ` · ${formatPaise(f.totals.overduePaise)} overdue` : ''}
                </small>
              </div>
              <div className="sa-card">
                <strong>{formatPaise(f.totals.paidPaise)}</strong>
                <small>paid so far</small>
              </div>
            </div>
            <div className="sa-block">
              <h3>Invoices</h3>
              {f.invoices.length === 0 ? (
                <p className="empty">No invoices.</p>
              ) : (
                <ul className="sa-list">
                  {f.invoices.map((i) => {
                    const open = ['UNPAID', 'PARTIALLY_PAID'].includes(i.status);
                    return (
                      <li key={i.id}>
                        <div>
                          <strong>{i.description}</strong>
                          <small>
                            {i.invoiceNumber} · due {formatDate(i.dueDate)}
                          </small>
                          <small>
                            {open
                              ? `${formatPaise(i.balancePaise)} left of ${formatPaise(Number(i.grossPaise) - Number(i.discountPaise) + Number(i.lateFeePaise))}`
                              : humanize(i.status)}
                          </small>
                        </div>
                        {open && f.payOnline && (
                          <button className="primary" disabled={busy === i.id} onClick={() => pay(i)}>
                            {busy === i.id ? 'Opening…' : 'Pay'}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {!f.payOnline && f.invoices.some((i) => ['UNPAID', 'PARTIALLY_PAID'].includes(i.status)) && (
                <small className="muted">Pay at the institute office; online payment is not set up.</small>
              )}
            </div>
            <div className="sa-block">
              <h3>Payments</h3>
              {f.payments.length === 0 ? (
                <p className="empty">No payments yet.</p>
              ) : (
                <ul className="sa-list">
                  {f.payments.map((p) => (
                    <li key={p.id}>
                      <div>
                        <strong>{formatPaise(p.amountPaise)}</strong>
                        <small>
                          {humanize(p.method)} · {formatDate(p.paidAt)} · {p.invoiceNumber}
                        </small>
                      </div>
                      {p.receiptId && <button onClick={() => showReceipt(p.receiptId)}>Receipt</button>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {f.statement.length > 0 && (
              <details className="sa-block">
                <summary>Statement</summary>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Entry</th>
                        <th>Charge</th>
                        <th>Paid</th>
                        <th>Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {f.statement.map((e, n) => (
                        <tr key={n}>
                          <td>{formatDate(e.date)}</td>
                          <td>{e.description}</td>
                          <td>{Number(e.debitPaise) ? formatPaise(e.debitPaise) : ''}</td>
                          <td>{Number(e.creditPaise) ? formatPaise(e.creditPaise) : ''}</td>
                          <td>{formatPaise(e.balancePaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        )}
      </Show>
      {receipt && (
        <Modal title={`Receipt ${receipt.receiptNumber}`} close={() => setReceipt(null)} wide>
          <FeeDocument receipt={receipt} />
          <div className="doc-actions no-print">
            <PrintButton label="Download / print" />
          </div>
        </Modal>
      )}
    </Screen>
  );
}

// More ---------------------------------------------------------------------------------------------

function Timetable({ client, back }) {
  const tt = useStudent(client, '/student/timetable');
  return (
    <Screen title="Timetable" back={back}>
      <Show resource={tt} what="timetable">
        {(t) =>
          t.entries.length === 0 ? (
            <p className="empty">No timetable yet.</p>
          ) : (
            [1, 2, 3, 4, 5, 6, 7]
              .filter((d) => t.entries.some((e) => e.dayOfWeek === d))
              .map((d) => (
                <div key={d} className={'sa-block' + (d === t.today ? ' sa-today' : '')}>
                  <h3>
                    {DAYS[d]}
                    {d === t.today ? ' · today' : ''}
                  </h3>
                  <ul className="sa-list">
                    {t.entries
                      .filter((e) => e.dayOfWeek === d)
                      .map((e) => (
                        <li key={e.id}>
                          <span className="sa-time">
                            {e.startsAt}–{e.endsAt}
                          </span>
                          <div>
                            <strong>{e.subjectName}</strong>
                            <small>{[e.teacherName, e.room, e.groupName].filter(Boolean).join(' · ')}</small>
                          </div>
                        </li>
                      ))}
                  </ul>
                </div>
              ))
          )
        }
      </Show>
    </Screen>
  );
}

function Attendance({ client, back }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const att = useStudent(client, `/student/attendance?month=${month}`);
  return (
    <Screen title="Attendance" back={back}>
      <label className="sa-inline">
        Month{' '}
        <input
          type="month"
          value={month}
          max={new Date().toISOString().slice(0, 7)}
          onChange={(e) => e.target.value && setMonth(e.target.value)}
        />
      </label>
      <Show resource={att} what="attendance">
        {(a) => (
          <>
            <div className="sa-cards">
              <div className="sa-card">
                <strong>{a.totals.percentage == null ? '—' : `${a.totals.percentage}%`}</strong>
                <small>attendance</small>
              </div>
              <div className="sa-card">
                <strong>
                  {a.totals.present + a.totals.late} / {a.totals.marked}
                </strong>
                <small>days present{a.totals.late ? ` (${a.totals.late} late)` : ''}</small>
              </div>
            </div>
            {a.days.length === 0 ? (
              <p className="empty">No attendance marked this month.</p>
            ) : (
              <ul className="sa-list">
                {a.days.map((d) => (
                  <li key={d.id}>
                    <div>
                      <strong>{formatDate(d.date)}</strong>
                      <small>{[d.subjectName, d.remarks].filter(Boolean).join(' · ')}</small>
                    </div>
                    <span className={'badge ' + d.status.toLowerCase()}>{humanize(d.status)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Show>
    </Screen>
  );
}

function CalendarScreen({ client, back }) {
  const cal = useStudent(client, '/student/calendar');
  return (
    <Screen title="Calendar" back={back}>
      <Show resource={cal} what="calendar">
        {(c) =>
          c.events.length === 0 ? (
            <p className="empty">Nothing on the calendar for the next three months.</p>
          ) : (
            <ul className="sa-list">
              {c.events.map((e) => (
                <li key={e.id}>
                  <div>
                    <strong>{e.title}</strong>
                    <small>
                      {formatDate(e.startsOn)}
                      {e.endsOn !== e.startsOn ? ` – ${formatDate(e.endsOn)}` : ''}
                    </small>
                    {e.description && <small>{e.description}</small>}
                  </div>
                  <span className={'badge ' + e.kind.toLowerCase()}>{humanize(e.kind)}</span>
                </li>
              ))}
            </ul>
          )
        }
      </Show>
    </Screen>
  );
}

function Notices({ client, back }) {
  const notices = useStudent(client, '/student/notices');
  return (
    <Screen title="Notice board" back={back}>
      <Show resource={notices} what="notices">
        {(items) =>
          items.length === 0 ? (
            <p className="empty">No notices.</p>
          ) : (
            items.map((n) => (
              <article key={n.id} className={'panel sa-notice' + (n.pinned ? ' pinned' : '')}>
                <h3>
                  {n.pinned && <span className="badge">Pinned</span>} {n.title}
                </h3>
                <p className="sa-pre">{n.body}</p>
                <small className="muted">
                  {n.audienceLabel} · {formatDateTime(n.publishAt)}
                  {n.createdByName ? ` · ${n.createdByName}` : ''}
                </small>
              </article>
            ))
          )
        }
      </Show>
    </Screen>
  );
}

function Documents({ client, back, features }) {
  const docs = useStudent(client, features.certificates ? '/student/documents' : null);
  const [error, setError] = useState('');
  return (
    <Screen title="Certificates and ID card" back={back}>
      <ErrorLine error={error} />
      {features.idCard && (
        <section className="panel sa-practice-link">
          <div>
            <strong>Student ID card</strong>
            <small>Your current card as a PDF.</small>
          </div>
          <button onClick={() => openPdf(client, '/student/id-card', setError)}>Open</button>
        </section>
      )}
      {features.certificates && (
        <Show resource={docs} what="certificates">
          {(items) =>
            items.length === 0 ? (
              <p className="empty">No certificates issued to you yet.</p>
            ) : (
              <ul className="sa-list">
                {items.map((d) => (
                  <li key={d.id}>
                    <div>
                      <strong>{d.name}</strong>
                      <small>
                        {d.documentNumber} · issued {formatDate(d.issuedAt)}
                      </small>
                      {d.status === 'CANCELLED' && <small className="error">Cancelled: {d.cancelReason}</small>}
                    </div>
                    <button onClick={() => openPdf(client, `/student/documents/${d.id}/pdf`, setError)}>PDF</button>
                  </li>
                ))}
              </ul>
            )
          }
        </Show>
      )}
    </Screen>
  );
}

function Profile({ student, back }) {
  return (
    <Screen title="My profile" back={back}>
      <section className="panel">
        <Facts
          items={[
            ['Name', student.fullName],
            ['Student ID', student.studentCode],
            ['Class', student.classLabel],
            ['Roll number', student.rollNumber],
            ['Branch', student.branchName],
            ['Session', student.sessionName],
            ['Date of birth', formatDate(student.dateOfBirth)],
            ['Admitted', formatDate(student.admissionDate)],
            ['Email', student.email],
            ['Phone', student.phone],
            ['Status', humanize(student.status)],
          ]}
        />
        <small className="muted">To correct anything here, contact your institute office.</small>
      </section>
    </Screen>
  );
}

function More({ features, go }) {
  const items = [
    features.timetable && ['timetable', 'timetable', 'Timetable'],
    features.attendance && ['attendance', 'attendance', 'Attendance'],
    features.calendar && ['calendar', 'calendar', 'Calendar and holidays'],
    features.notices && ['notices', 'megaphone', 'Notice board'],
    features.aiPractice && ['practice', 'sparkle', 'Practice quizzes'],
    (features.certificates || features.idCard) && ['documents', 'documents', 'Certificates and ID card'],
    ['profile', 'profile', 'My profile'],
  ].filter(Boolean);
  return (
    <Screen title="More">
      <ul className="sa-menu">
        {items.map(([screen, icon, label]) => (
          <li key={screen}>
            <button onClick={() => go(screen)}>
              <Icon name={icon} />
              <span>{label}</span>
              <span aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
    </Screen>
  );
}

// Shell --------------------------------------------------------------------------------------------

const TABS = [
  ['home', 'home', 'Home'],
  ['homework', 'homework', 'Homework'],
  ['tests', 'exams', 'Tests'],
  ['fees', 'rupee', 'Fees'],
  ['more', 'more', 'More'],
];
const TAB_OF = {
  notifications: 'home',
  results: 'tests',
  practice: 'tests',
  documents: 'more',
  timetable: 'more',
  attendance: 'more',
  calendar: 'more',
  notices: 'more',
  profile: 'more',
};

export function StudentApp({ client }) {
  const home = useStudent(client, '/student/home');
  const [screen, setScreen] = useState('home');
  const [homeworkId, setHomeworkId] = useState(null);
  const go = useCallback((next) => {
    setHomeworkId(null);
    setScreen(next === 'results' ? 'tests' : next);
    window.scrollTo(0, 0);
  }, []);
  const reloadHome = home.reload;

  if (home.error) return <ErrorLine error={home.error} />;
  if (!home.data) return <p className="empty">Loading…</p>;
  const { features, student } = home.data;
  const tabs = TABS.filter(([key]) =>
    key === 'homework'
      ? features.homework
      : key === 'tests'
        ? features.tests || features.aiPractice
        : key === 'fees'
          ? features.fees
          : true,
  );
  const back = () => go(TAB_OF[screen] ?? 'home');

  let body;
  if (screen === 'homework' && homeworkId) {
    body = <HomeworkDetail client={client} id={homeworkId} back={() => setHomeworkId(null)} />;
  } else {
    switch (screen) {
      case 'notifications':
        body = (
          <Notifications
            client={client}
            back={() => {
              reloadHome();
              go('home');
            }}
            go={go}
            onSeen={reloadHome}
          />
        );
        break;
      case 'homework':
        body = <HomeworkList client={client} open={setHomeworkId} />;
        break;
      case 'tests':
        body = <Tests client={client} features={features} openPractice={() => go('practice')} />;
        break;
      case 'practice':
        body = <Practice client={client} back={back} />;
        break;
      case 'fees':
        body = <Fees client={client} student={student} />;
        break;
      case 'more':
        body = <More features={features} go={go} />;
        break;
      case 'timetable':
        body = <Timetable client={client} back={back} />;
        break;
      case 'attendance':
        body = <Attendance client={client} back={back} />;
        break;
      case 'calendar':
        body = <CalendarScreen client={client} back={back} />;
        break;
      case 'notices':
        body = <Notices client={client} back={back} />;
        break;
      case 'documents':
        body = <Documents client={client} back={back} features={features} />;
        break;
      case 'profile':
        body = <Profile student={student} back={back} />;
        break;
      default:
        body = <Home home={home.data} go={go} />;
    }
  }
  const activeTab = TAB_OF[screen] ?? screen;
  return (
    <div className="student-app">
      <div className="sa-body">{body}</div>
      <nav className="sa-tabbar" aria-label="Student app">
        {tabs.map(([key, icon, label]) => (
          <button
            key={key}
            className={activeTab === key ? 'active' : ''}
            aria-current={activeTab === key ? 'page' : undefined}
            onClick={() => {
              if (key === 'home') reloadHome();
              go(key);
            }}
          >
            <Icon name={icon} size={22} />
            <span>{label}</span>
            {key === 'home' && home.data.unread > 0 && <span className="sa-dot small" aria-hidden="true" />}
          </button>
        ))}
      </nav>
    </div>
  );
}
