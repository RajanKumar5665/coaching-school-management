import React, { useState } from 'react';

import { request } from '../api.js';
import { formatDate, humanize } from '../format.js';
import { LogoMark } from '../icons.jsx';
import { ErrorLine, Facts } from '../ui.jsx';

// Signed-out result check: /results?institute=INST-01001 (the link an institute shares). Students find
// their published results with their student code and date of birth; anyone can check a marksheet's
// verification code. Nothing is stored in the browser.

const OUTCOME_LABEL = { PASS: 'Pass', FAIL: 'Fail', ABSENT: 'Absent' };
const num = (v) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, ''));

function ResultCard({ result }) {
  return (
    <article className="marksheet public">
      <header>
        <div>
          <strong>{result.examName}</strong>
          <small>
            {humanize(result.examType)} · {formatDate(result.startsOn)}
          </small>
        </div>
        <div className="statement-meta">
          <span>{OUTCOME_LABEL[result.outcome]}</span>
          <small>Published {formatDate(result.publishedAt)}</small>
        </div>
      </header>
      <Facts
        items={[
          ['Student', result.studentName],
          ['Class', result.classLabel],
          ['Total', `${num(result.totalMarks)} / ${num(result.maxTotal)}`],
          ['Percentage', `${num(result.percentage)}%`],
          ['Grade', result.grade ?? '—'],
          ['Rank', result.rank ?? '—'],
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
          {result.subjects.map((s) => (
            <tr key={s.subject}>
              <td>{s.subject}</td>
              <td>{num(s.maxMarks)}</td>
              <td className={s.passed ? undefined : 'failed'}>{s.absent ? 'Absent' : num(s.marks)}</td>
              <td>{s.grade ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.resultNote && <p className="muted-note">{result.resultNote}</p>}
      <small className="muted-note">Verification code {result.verificationCode}</small>
    </article>
  );
}

export function PublicResults() {
  const params = new URLSearchParams(location.search);
  const [instituteCode, setInstituteCode] = useState(params.get('institute') ?? '');
  const [mode, setMode] = useState(params.get('code') ? 'verify' : 'lookup');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState(null);
  const [verified, setVerified] = useState(null);

  async function lookup(event) {
    event.preventDefault();
    const { studentCode, dateOfBirth } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    setFound(null);
    try {
      const { data } = await request('/public/results/lookup', {
        method: 'POST',
        body: { instituteCode: instituteCode.trim(), studentCode: studentCode.trim(), dateOfBirth },
      });
      setFound(data);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(event) {
    event.preventDefault();
    const { code } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    setVerified(null);
    try {
      const tail = `${encodeURIComponent(instituteCode.trim())}/${encodeURIComponent(code.trim())}`;
      // The same code box checks marksheets first, then issued certificates.
      try {
        setVerified({ kind: 'marksheet', ...(await request(`/public/results/verify/${tail}`)).data });
      } catch (failure) {
        if (failure.status !== 404) throw failure;
        setVerified({ kind: 'certificate', ...(await request(`/public/documents/verify/${tail}`)).data });
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="public-results">
      <header className="public-brand">
        <LogoMark size={36} />
        <div>
          <strong>Result check</strong>
          <small>{found?.institute.name ?? verified?.institute.name ?? 'Northstar'}</small>
        </div>
      </header>
      <section className="panel">
        <div className="tabs" role="tablist">
          {[
            ['lookup', 'Find my result'],
            ['verify', 'Verify a marksheet or certificate'],
          ].map(([key, title]) => (
            <button
              key={key}
              role="tab"
              aria-selected={mode === key}
              className={mode === key ? 'active' : ''}
              onClick={() => {
                setMode(key);
                setError('');
              }}
            >
              {title}
            </button>
          ))}
        </div>
        <form className="editor" onSubmit={mode === 'lookup' ? lookup : verify}>
          <label>
            Institute code
            <input
              required
              maxLength={24}
              placeholder="INST-01001"
              value={instituteCode}
              onChange={(e) => setInstituteCode(e.target.value)}
            />
          </label>
          {mode === 'lookup' ? (
            <>
              <label>
                Student code
                <input name="studentCode" required maxLength={40} autoComplete="off" />
              </label>
              <label>
                Date of birth
                <input name="dateOfBirth" type="date" required />
              </label>
            </>
          ) : (
            <label>
              Verification code
              <input
                name="code"
                required
                minLength={12}
                maxLength={12}
                autoComplete="off"
                defaultValue={params.get('code') ?? ''}
                placeholder="12 characters, printed on the marksheet or certificate"
              />
            </label>
          )}
          <ErrorLine error={error} />
          <button className="primary" disabled={busy}>
            {busy ? 'Checking…' : mode === 'lookup' ? 'Show results' : 'Verify'}
          </button>
        </form>
      </section>
      {mode === 'lookup' && found && found.results.map((r) => <ResultCard key={r.verificationCode} result={r} />)}
      {mode === 'verify' && verified?.kind === 'certificate' && (
        <section className={'panel verify ' + (verified.valid ? 'ok' : 'stale')}>
          <h2>
            {verified.valid
              ? `Genuine ${verified.documentName.toLowerCase()}`
              : `Cancelled ${verified.documentName.toLowerCase()}`}
          </h2>
          <p className="muted-note">
            {verified.valid
              ? 'This code matches a certificate issued by the institute.'
              : 'The institute cancelled this certificate; it is no longer valid.'}
          </p>
          <Facts
            items={[
              ['Number', verified.documentNumber],
              ['Student', `${verified.studentName} · ${verified.studentCode}`],
              ['Class', verified.classLabel ?? '—'],
              ['Issued', formatDate(verified.issuedAt)],
              ...(verified.cancelledAt ? [['Cancelled', formatDate(verified.cancelledAt)]] : []),
            ]}
          />
        </section>
      )}
      {mode === 'verify' && verified?.kind === 'marksheet' && (
        <section className={'panel verify ' + (verified.valid ? 'ok' : 'stale')}>
          <h2>{verified.valid ? 'Genuine marksheet' : 'Superseded marksheet'}</h2>
          <p className="muted-note">
            {verified.valid
              ? 'This code matches a published result.'
              : 'This result was withdrawn and replaced; ask the institute for the current marksheet.'}
          </p>
          <Facts
            items={[
              ['Student', `${verified.studentName} · ${verified.studentCode}`],
              ['Exam', verified.examName],
              ['Class', verified.classLabel],
              ['Total', `${num(verified.totalMarks)} / ${num(verified.maxTotal)}`],
              ['Percentage', `${num(verified.percentage)}%`],
              ['Grade', verified.grade ?? '—'],
              ['Result', OUTCOME_LABEL[verified.outcome]],
              ['Published', formatDate(verified.publishedAt)],
            ]}
          />
        </section>
      )}
    </main>
  );
}
