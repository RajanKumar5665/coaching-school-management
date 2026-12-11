import React, { useState } from 'react';

import { toOptions, useAcademicOptions } from '../academic-options.js';
import { formatDate, humanize } from '../format.js';
import { P, can, isSchool } from '../permissions.js';
import {
  Badge,
  ErrorLine,
  Facts,
  FormModal,
  Loaded,
  Modal,
  Pager,
  Table,
  Tabs,
  useAction,
  useResource,
} from '../ui.jsx';
import {
  PaperAttempts,
  PaperQuestions,
  QuestionBank,
  formatDateTime,
  fromLocalInput,
  toLocalInput,
} from './online-tests.jsx';
import { AiQuestionDrafts } from './ai-questions.jsx';
import { saveBlob } from './student-files.jsx';

const EXAM_TYPES = ['UNIT_TEST', 'TERM', 'HALF_YEARLY', 'ANNUAL', 'MOCK', 'OTHER'].map((v) => ({
  value: v,
  label: humanize(v),
}));
const STATUS_HELP = {
  DRAFT: 'Set up the papers, then open marks entry.',
  MARKS_ENTRY: 'Teachers are entering marks. Send for review once every sheet is complete.',
  REVIEW: 'Marks are locked. Check the results, then publish or reopen marks entry.',
  PUBLISHED: 'Results are published and frozen. Withdraw only to correct a mistake.',
};
const OUTCOME_LABEL = { PASS: 'Pass', FAIL: 'Fail', ABSENT: 'Absent' };
const num = (v) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, ''));

/** A common 8-point scale to start from; every value can be changed before saving. */
const STARTER_BANDS = [
  ['A1', 91, 10],
  ['A2', 81, 9],
  ['B1', 71, 8],
  ['B2', 61, 7],
  ['C1', 51, 6],
  ['C2', 41, 5],
  ['D', 33, 4],
  ['E', 0, null],
].map(([grade, minPercent, gradePoint]) => ({ grade, minPercent: String(minPercent), gradePoint: gradePoint ?? '' }));

// Grading scales ---------------------------------------------------------------------------

function ScaleForm({ client, scale, close, saved }) {
  const [name, setName] = useState(scale?.name ?? 'Standard grades');
  const [isDefault, setIsDefault] = useState(scale?.isDefault ?? false);
  const [bands, setBands] = useState(
    scale
      ? scale.bands.map((b) => ({ ...b, minPercent: String(b.minPercent), gradePoint: b.gradePoint ?? '' }))
      : STARTER_BANDS,
  );
  const action = useAction(saved);
  const setBand = (i, key, value) => setBands((rows) => rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const submit = (event) => {
    event.preventDefault();
    const payload = bands.map((b) => ({
      grade: b.grade.trim(),
      minPercent: Number(b.minPercent),
      gradePoint: b.gradePoint === '' ? null : Number(b.gradePoint),
      ...(b.remark ? { remark: b.remark } : {}),
    }));
    action.run(async () => {
      if (scale) {
        await client.call(`/exams/grading-scales/${scale.id}`, {
          method: 'PATCH',
          body: {
            version: scale.version,
            name,
            ...(isDefault && !scale.isDefault ? { isDefault } : {}),
            bands: payload,
          },
        });
      } else {
        await client.call('/exams/grading-scales', { method: 'POST', body: { name, isDefault, bands: payload } });
      }
    }, 'Grading scale saved.');
  };
  return (
    <Modal title={scale ? 'Edit grading scale' : 'New grading scale'} close={close} locked={action.busy} wide>
      <form className="editor" onSubmit={submit}>
        <label>
          Name
          <input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!scale?.isDefault && (
          <label className="checkbox">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> Use for new
            exams by default
          </label>
        )}
        <p className="muted-note">
          A score gets the grade of the highest band whose minimum it reaches. The lowest band must start at 0%.
          Published results keep the grades they were published with.
        </p>
        <div className="table-scroll">
          <table className="band-table">
            <thead>
              <tr>
                <th>Grade</th>
                <th>From %</th>
                <th>Grade point</th>
                <th>Remark</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {bands.map((b, i) => (
                <tr key={i}>
                  <td>
                    <input
                      aria-label="Grade"
                      required
                      maxLength={8}
                      value={b.grade}
                      onChange={(e) => setBand(i, 'grade', e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      aria-label="Minimum percentage"
                      required
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={b.minPercent}
                      onChange={(e) => setBand(i, 'minPercent', e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      aria-label="Grade point"
                      type="number"
                      min="0"
                      max="10"
                      step="0.01"
                      value={b.gradePoint}
                      onChange={(e) => setBand(i, 'gradePoint', e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      aria-label="Remark"
                      maxLength={60}
                      value={b.remark ?? ''}
                      onChange={(e) => setBand(i, 'remark', e.target.value)}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="danger"
                      disabled={bands.length === 1}
                      onClick={() => setBands((rows) => rows.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          disabled={bands.length >= 20}
          onClick={() => setBands((rows) => [...rows, { grade: '', minPercent: '', gradePoint: '' }])}
        >
          Add band
        </button>
        <ErrorLine error={action.error} />
        <button className="primary" disabled={action.busy}>
          {action.busy ? 'Saving…' : 'Save scale'}
        </button>
      </form>
    </Modal>
  );
}

function GradingScales({ client, manage, onSaved }) {
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/exams/grading-scales', revision);
  const saved = (message) => {
    setEditing(null);
    setNotice(message);
    setRevision((r) => r + 1);
    onSaved();
  };
  return (
    <section className="panel">
      <div className="toolbar">
        <p className="muted-note">Grades printed on results and marksheets.</p>
        {manage && (
          <button className="primary" onClick={() => setEditing('new')}>
            New grading scale
          </button>
        )}
      </div>
      {notice && <p className="notice">{notice}</p>}
      <Loaded resource={resource} what="grading scales">
        {(scales) => (
          <Table
            columns={[
              { key: 'name', title: 'Scale', render: (v, r) => (r.isDefault ? `${v} (default)` : v) },
              {
                key: 'bands',
                title: 'Bands',
                render: (bands) => bands.map((b) => `${b.grade} ≥ ${num(b.minPercent)}%`).join(' · '),
              },
              { key: 'examCount', title: 'Exams' },
            ]}
            rows={scales}
            empty="No grading scale yet. Results show marks and percentages without grades until you add one."
            actions={manage ? (row) => <button onClick={() => setEditing(row)}>Edit</button> : undefined}
          />
        )}
      </Loaded>
      {editing && (
        <ScaleForm
          client={client}
          scale={editing === 'new' ? null : editing}
          close={() => setEditing(null)}
          saved={saved}
        />
      )}
    </section>
  );
}

// Exam setup -------------------------------------------------------------------------------

function ExamForm({ client, context, options, scales, exam, close, saved }) {
  const school = isSchool(context);
  const draft = !exam || exam.status === 'DRAFT';
  const fields = [
    { name: 'name', label: 'Name', placeholder: 'Term 1 examination', max: 120 },
    { name: 'examType', label: 'Type', type: 'select', options: EXAM_TYPES },
    ...(draft
      ? school
        ? [{ name: 'standardId', label: 'Class', type: 'select', options: toOptions(options.standards) }]
        : [
            { name: 'courseId', label: 'Course', type: 'select', options: toOptions(options.courses) },
            {
              name: 'batchId',
              label: 'Batch',
              type: 'select',
              optional: true,
              placeholder: 'Every batch of the course',
              resetOn: 'courseId',
              optionsFor: (v) => toOptions(options.batches.filter((b) => b.courseId === v.courseId)),
            },
          ]
      : []),
    ...(options.sessions.length
      ? [
          {
            name: 'academicSessionId',
            label: 'Academic session',
            type: 'select',
            optional: true,
            options: toOptions(options.sessions),
          },
        ]
      : []),
    { name: 'startsOn', label: 'Starts on', type: 'date' },
    { name: 'endsOn', label: 'Ends on', type: 'date' },
    {
      name: 'gradingScaleId',
      label: 'Grading scale',
      type: 'select',
      optional: true,
      placeholder: scales.length ? 'Institute default' : 'No grades',
      options: scales.map((s) => ({ value: s.id, label: s.name })),
    },
    { name: 'resultNote', label: 'Note on results', type: 'textarea', optional: true, max: 500 },
  ];
  const current = options.sessions.find((s) => s.isCurrent);
  const initial = exam
    ? {
        name: exam.name,
        examType: exam.examType,
        academicSessionId: exam.academicSessionId ?? '',
        standardId: exam.standardId ?? '',
        courseId: exam.courseId ?? '',
        batchId: exam.batchId ?? '',
        startsOn: exam.startsOn,
        endsOn: exam.endsOn,
        gradingScaleId: exam.gradingScaleId ?? '',
        resultNote: exam.resultNote ?? '',
      }
    : { examType: 'TERM', academicSessionId: current?.id ?? '' };
  return (
    <FormModal
      title={exam ? 'Edit exam' : 'New exam'}
      fields={fields}
      initial={initial}
      submitLabel={exam ? 'Save exam' : 'Create exam'}
      close={close}
      onSubmit={async (body) => {
        if (exam) {
          const changes = { version: exam.version };
          for (const [key, value] of Object.entries(initial)) {
            const next = body[key] ?? '';
            if (next !== value) changes[key] = next === '' ? null : next;
          }
          if (Object.keys(changes).length === 1) return close();
          await client.call(`/exams/${exam.id}`, { method: 'PATCH', body: changes });
        } else {
          await client.call('/exams', { method: 'POST', body });
        }
        saved(exam ? 'Exam updated.' : 'Exam created. Add its papers next.');
      }}
    />
  );
}

function PaperForm({ client, options, exam, paper, close, saved }) {
  const subjects = options.subjects.filter((s) =>
    exam.standardId
      ? !s.courseId && (!s.standardId || s.standardId === exam.standardId)
      : !s.standardId && (!s.courseId || s.courseId === exam.courseId),
  );
  const isOnline = (values) => (paper ? paper.mode === 'ONLINE' : values.mode === 'ONLINE');
  const started = paper?.attemptCount > 0;
  const fields = [
    ...(paper
      ? []
      : [
          { name: 'subjectId', label: 'Subject', type: 'select', options: toOptions(subjects) },
          {
            name: 'mode',
            label: 'How it is taken',
            type: 'select',
            options: [
              { value: 'OFFLINE', label: 'On paper (marks typed in)' },
              { value: 'ONLINE', label: 'Online test (auto-graded)' },
            ],
          },
        ]),
    { name: 'examDate', label: 'Date', type: 'date', optional: true, visible: (v) => !isOnline(v) },
    { name: 'startTime', label: 'Starts at', type: 'time', optional: true, visible: (v) => !isOnline(v) },
    {
      name: 'opensAt',
      label: 'Opens',
      type: 'datetime-local',
      visible: isOnline,
      disabled: started,
      help: 'Students can start from this time.',
    },
    {
      name: 'closesAt',
      label: 'Closes',
      type: 'datetime-local',
      visible: isOnline,
      help: 'Nobody can start or answer after this; attempts end here at the latest.',
    },
    {
      name: 'durationMinutes',
      label: 'Time allowed (minutes)',
      type: 'number',
      min: 1,
      max: 600,
      visible: isOnline,
      disabled: started,
    },
    {
      name: 'shuffleQuestions',
      label: 'Shuffle the question order for each student',
      type: 'checkbox',
      visible: isOnline,
      disabled: started,
    },
    {
      name: 'maxMarks',
      label: 'Maximum marks',
      type: 'number',
      min: 1,
      max: 1000,
      disabled: paper?.mode === 'ONLINE' && paper.questionCount > 0,
      help: paper?.mode === 'ONLINE' ? 'Set by the questions once you add them.' : undefined,
    },
    { name: 'passMarks', label: 'Pass marks', type: 'number', min: 0, max: 1000 },
    { name: 'displayOrder', label: 'Order on the marksheet', type: 'number', min: 0, max: 100, optional: true },
  ];
  const initial = paper
    ? {
        examDate: paper.examDate ?? '',
        startTime: paper.startTime ?? '',
        maxMarks: String(paper.maxMarks),
        passMarks: String(paper.passMarks),
        displayOrder: String(paper.displayOrder),
        opensAt: toLocalInput(paper.opensAt),
        closesAt: toLocalInput(paper.closesAt),
        durationMinutes: paper.durationMinutes == null ? '' : String(paper.durationMinutes),
        shuffleQuestions: paper.shuffleQuestions,
      }
    : {
        mode: 'OFFLINE',
        maxMarks: '100',
        passMarks: '33',
        displayOrder: String(exam.papers.length + 1),
        durationMinutes: '60',
        shuffleQuestions: true,
      };
  return (
    <FormModal
      title={paper ? `Edit ${paper.subjectName} paper` : 'Add paper'}
      fields={fields}
      initial={initial}
      submitLabel={paper ? 'Save paper' : 'Add paper'}
      close={close}
      onSubmit={async (body) => {
        if (paper) {
          const changes = { version: paper.version };
          for (const key of ['examDate', 'startTime']) {
            if ((body[key] ?? '') !== initial[key]) changes[key] = body[key] ?? null;
          }
          for (const key of ['maxMarks', 'passMarks', 'displayOrder', 'durationMinutes']) {
            if (body[key] !== undefined && String(body[key]) !== initial[key]) changes[key] = body[key];
          }
          for (const key of ['opensAt', 'closesAt']) {
            if (body[key] && body[key] !== initial[key]) changes[key] = fromLocalInput(body[key]);
          }
          if (paper.mode === 'ONLINE') {
            if (body.shuffleQuestions !== initial.shuffleQuestions) changes.shuffleQuestions = body.shuffleQuestions;
            delete changes.examDate;
            delete changes.startTime;
            if (started) for (const key of ['opensAt', 'durationMinutes', 'shuffleQuestions']) delete changes[key];
            if (paper.questionCount > 0) delete changes.maxMarks;
          }
          if (Object.keys(changes).length === 1) return close();
          await client.call(`/exams/${exam.id}/papers/${paper.id}`, { method: 'PATCH', body: changes });
        } else {
          const payload = { ...body };
          if (payload.mode === 'ONLINE') {
            payload.opensAt = fromLocalInput(payload.opensAt);
            payload.closesAt = fromLocalInput(payload.closesAt);
          } else {
            delete payload.shuffleQuestions;
          }
          await client.call(`/exams/${exam.id}/papers`, { method: 'POST', body: payload });
        }
        saved(paper ? 'Paper updated.' : 'Paper added.');
      }}
    />
  );
}

// Marks entry ------------------------------------------------------------------------------

function MarksSheet({ client, exam, sheet, close, saved }) {
  const group = sheet.sectionId ? { sectionId: sheet.sectionId } : { batchId: sheet.batchId };
  const query = new URLSearchParams(group);
  const [revision, setRevision] = useState(0);
  const resource = useResource(client, `/exams/${exam.id}/papers/${sheet.paperId}/marks?${query}`, revision);
  const [edits, setEdits] = useState({});
  const action = useAction((message) => {
    setEdits({});
    setRevision((r) => r + 1);
    saved(message);
  });
  const online = exam.papers?.find((p) => p.id === sheet.paperId)?.mode === 'ONLINE';
  const editable = exam.status === 'MARKS_ENTRY' && !online;
  const max = sheet.maxMarks;
  const valueOf = (row) => edits[row.studentId] ?? row;
  const change = (row, patch) =>
    setEdits((all) => ({ ...all, [row.studentId]: { ...valueOf(row), ...patch, touched: true } }));
  const submit = (event) => {
    event.preventDefault();
    const rows = resource.payload.data.students;
    const entries = rows
      .filter((r) => edits[r.studentId]?.touched)
      .map((r) => {
        const v = edits[r.studentId];
        const marks = v.isAbsent || v.marks === '' || v.marks == null ? null : Number(v.marks);
        return {
          studentId: r.studentId,
          isAbsent: Boolean(v.isAbsent),
          marks,
          remarks: v.remarks || null,
          version: r.version,
        };
      });
    if (entries.length === 0) {
      action.setError('Nothing changed.');
      return;
    }
    const bad = entries.find((e) => !e.isAbsent && (e.marks == null || e.marks < 0 || e.marks > max));
    if (bad) {
      action.setError(`Enter marks between 0 and ${max}, or tick Absent.`);
      return;
    }
    action.run(async () => {
      await client.call(`/exams/${exam.id}/papers/${sheet.paperId}/marks`, {
        method: 'PUT',
        body: { ...group, entries },
      });
      return `Saved ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.`;
    });
  };
  return (
    <Modal title={`${sheet.subjectName} · ${sheet.groupName}`} close={close} locked={action.busy} wide>
      <Loaded resource={resource} what="marks">
        {({ students }) => (
          <form className="editor marks-sheet" onSubmit={submit}>
            <p className="muted-note">
              Out of {num(max)}.{' '}
              {online
                ? 'Marks come from the online test: a submitted or timed-out attempt sets them, and students who never start are marked absent when the exam goes for review.'
                : `Every student needs marks or Absent before the exam can go for review.${
                    editable ? '' : ' Marks are locked at this stage.'
                  }`}
            </p>
            {students.length === 0 ? (
              <p className="empty">No active students in this class or batch.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Roll</th>
                      <th>Student</th>
                      <th>Marks</th>
                      <th>Absent</th>
                      <th>Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {students.map((row) => {
                      const v = valueOf(row);
                      const missing = row.version == null && !edits[row.studentId];
                      return (
                        <tr key={row.studentId} className={missing ? 'row-missing' : undefined}>
                          <td>{row.rollNumber ?? '—'}</td>
                          <td>
                            {row.fullName}
                            <small className="muted"> {row.studentCode}</small>
                          </td>
                          <td>
                            <input
                              aria-label={`Marks for ${row.fullName}`}
                              type="number"
                              min="0"
                              max={max}
                              step="0.25"
                              disabled={!editable || v.isAbsent}
                              value={v.isAbsent ? '' : (v.marks ?? '')}
                              onChange={(e) => change(row, { marks: e.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              aria-label={`${row.fullName} absent`}
                              type="checkbox"
                              disabled={!editable}
                              checked={Boolean(v.isAbsent)}
                              onChange={(e) => change(row, { isAbsent: e.target.checked })}
                            />
                          </td>
                          <td>
                            <input
                              aria-label={`Remarks for ${row.fullName}`}
                              maxLength={200}
                              disabled={!editable}
                              value={v.remarks ?? ''}
                              onChange={(e) => change(row, { remarks: e.target.value })}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <ErrorLine error={action.error} />
            {editable && students.length > 0 && (
              <button className="primary" disabled={action.busy}>
                {action.busy ? 'Saving…' : 'Save marks'}
              </button>
            )}
          </form>
        )}
      </Loaded>
    </Modal>
  );
}

function Sheets({ client, exam, onChanged }) {
  const [open, setOpen] = useState(null);
  // The exam detail reloads after every save, which remounts this list with fresh counts.
  const resource = useResource(client, `/exams/${exam.id}/sheets`);
  return (
    <>
      <Loaded resource={resource} what="marks sheets">
        {(sheets) => (
          <Table
            columns={[
              { key: 'subjectName', title: 'Subject' },
              { key: 'groupName', title: 'Class / batch' },
              { key: 'maxMarks', title: 'Out of', render: num },
              {
                key: 'enteredCount',
                title: 'Entered',
                render: (v, r) => (
                  <span className={v < r.studentCount ? 'pending' : 'done'}>
                    {v} / {r.studentCount}
                  </span>
                ),
              },
            ]}
            rows={sheets.map((s) => ({ ...s, id: `${s.paperId}:${s.sectionId ?? s.batchId}` }))}
            empty={
              exam.papers?.length
                ? 'No marks sheets for you in this exam.'
                : 'Add papers first; each paper gets one sheet per section or batch.'
            }
            actions={(row) => (
              <button onClick={() => setOpen(row)}>
                {exam.status === 'MARKS_ENTRY' && exam.papers?.find((p) => p.id === row.paperId)?.mode !== 'ONLINE'
                  ? 'Enter marks'
                  : 'View'}
              </button>
            )}
          />
        )}
      </Loaded>
      {open && (
        <MarksSheet
          client={client}
          exam={exam}
          sheet={open}
          close={() => setOpen(null)}
          saved={(message) => {
            setOpen(null);
            onChanged(message);
          }}
        />
      )}
    </>
  );
}

// Results and marksheets ------------------------------------------------------------------

function Marksheet({ result, exam, context, profile }) {
  const verifyUrl = `${location.origin}/results?institute=${encodeURIComponent(context.instituteCode)}`;
  return (
    <article className="marksheet">
      <header>
        <div>
          <strong>{context.instituteName}</strong>
          {profile?.address && (
            <small>{[profile.address, profile.city, profile.state, profile.pincode].filter(Boolean).join(', ')}</small>
          )}
          {profile?.affiliationNumber && (
            <small>
              {profile.boardName || humanize(profile.affiliationBoard ?? '')} affiliation {profile.affiliationNumber}
            </small>
          )}
        </div>
        <div className="statement-meta">
          <span>Statement of marks</span>
          <small>{exam.name}</small>
          <small>{exam.academicSessionName ?? formatDate(exam.startsOn)}</small>
        </div>
      </header>
      <Facts
        items={[
          ['Student', result.studentName],
          ['Code', result.studentCode],
          ['Roll no.', result.rollNumber ?? '—'],
          ['Class', result.classLabel],
        ]}
      />
      <table>
        <thead>
          <tr>
            <th>Subject</th>
            <th>Max</th>
            <th>Pass</th>
            <th>Obtained</th>
            <th>Grade</th>
          </tr>
        </thead>
        <tbody>
          {result.subjects.map((s) => (
            <tr key={s.paperId ?? s.subject}>
              <td>{s.subject}</td>
              <td>{num(s.maxMarks)}</td>
              <td>{num(s.passMarks)}</td>
              <td className={s.passed ? undefined : 'failed'}>{s.absent ? 'Absent' : num(s.marks)}</td>
              <td>{s.grade ?? '—'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <th>{num(result.maxTotal)}</th>
            <th />
            <th>{num(result.totalMarks)}</th>
            <th>{result.grade ?? '—'}</th>
          </tr>
        </tfoot>
      </table>
      <Facts
        items={[
          ['Percentage', `${num(result.percentage)}%`],
          ['Result', OUTCOME_LABEL[result.outcome]],
          ['Rank', result.rank ?? '—'],
          ['Published', formatDate(result.publishedAt)],
        ]}
      />
      {exam.resultNote && <p className="muted-note">{exam.resultNote}</p>}
      <footer>
        <small>
          Verification code <strong>{result.verificationCode}</strong> — check it at {verifyUrl}
        </small>
        <span className="signature">{profile?.authorizedSignatoryName || 'Authorised signatory'}</span>
      </footer>
    </article>
  );
}

function PrintMarksheets({ client, context, exam, results, close }) {
  const institute = useResource(client, '/institution/profile');
  return (
    <Modal title={results.length === 1 ? 'Marksheet' : `Marksheets (${results.length})`} close={close} wide>
      <div id="marksheets">
        {results.map((r) => (
          <Marksheet key={r.studentId} result={r} exam={exam} context={context} profile={institute?.payload?.data} />
        ))}
      </div>
      <button className="no-print primary" onClick={() => window.print()}>
        Print
      </button>
    </Modal>
  );
}

function Results({ client, context, exam }) {
  const resource = useResource(client, `/exams/${exam.id}/results`, exam.version);
  const [printing, setPrinting] = useState(null);
  const [pdfNotice, setPdfNotice] = useState('');
  const pdf = useAction(setPdfNotice);
  // Numbered PDFs come from the documents module (marksheet number series and signature from its settings).
  const numbered =
    context.modules?.documents === 'ENABLED' && can(context, P.DOCUMENTS_ISSUE, P.DOCUMENTS_APPROVE, P.CREATE_EXAMS);
  const downloadPdf = (studentId, fileName) =>
    pdf.run(async () => {
      const query = studentId ? `?studentId=${studentId}` : '';
      saveBlob(await client.call(`/documents/marksheets/${exam.id}${query}`, { binary: true }), fileName);
      return 'Numbered PDF downloaded. Each result keeps its marksheet number on later downloads.';
    });
  const publicLink = `${location.origin}/results?institute=${encodeURIComponent(context.instituteCode)}`;
  return (
    <Loaded resource={resource} what="results">
      {(data) => (
        <>
          {data.provisional ? (
            <p className="notice">Provisional: worked out from the marks entered so far. Nothing is published yet.</p>
          ) : (
            <p className="notice">
              Published (round {exam.publicationRound}). Students check results at{' '}
              <a href={publicLink} target="_blank" rel="noreferrer">
                {publicLink}
              </a>{' '}
              with their student code and date of birth.
            </p>
          )}
          <section className="stats">
            <div>
              <span>Students</span>
              <strong>{data.summary.students}</strong>
            </div>
            <div>
              <span>Passed</span>
              <strong>{data.summary.passed}</strong>
            </div>
            <div>
              <span>Failed</span>
              <strong>{data.summary.failed}</strong>
            </div>
            <div>
              <span>Average</span>
              <strong>
                {data.summary.averagePercentage == null ? '—' : `${num(data.summary.averagePercentage)}%`}
              </strong>
              <small>
                Highest {data.summary.highestPercentage == null ? '—' : `${num(data.summary.highestPercentage)}%`}
              </small>
            </div>
          </section>
          <h3>Papers</h3>
          <Table
            columns={[
              { key: 'subjectName', title: 'Subject' },
              { key: 'maxMarks', title: 'Out of', render: num },
              { key: 'entered', title: 'Entered' },
              { key: 'absent', title: 'Absent' },
              { key: 'average', title: 'Average', render: num },
              { key: 'highest', title: 'Highest', render: num },
              { key: 'lowest', title: 'Lowest', render: num },
              { key: 'passed', title: 'Passed' },
            ]}
            rows={data.papers.map((p) => ({ ...p, id: p.paperId }))}
          />
          <div className="toolbar">
            <h3>Students</h3>
            {!data.provisional && data.results.length > 0 && (
              <button onClick={() => setPrinting(data.results)}>Print all marksheets</button>
            )}
            {numbered && !data.provisional && data.results.length > 0 && (
              <button
                disabled={pdf.busy}
                onClick={() => downloadPdf(null, `marksheets-${exam.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`)}
              >
                {pdf.busy ? 'Preparing…' : 'Numbered PDF (all)'}
              </button>
            )}
          </div>
          {pdfNotice && <p className="notice">{pdfNotice}</p>}
          <ErrorLine error={pdf.error} />
          <Table
            columns={[
              { key: 'rank', title: 'Rank', render: (v) => v ?? '—' },
              { key: 'studentName', title: 'Student', render: (v, r) => `${v} · ${r.studentCode}` },
              { key: 'classLabel', title: 'Class' },
              { key: 'totalMarks', title: 'Total', render: (v, r) => `${num(v)} / ${num(r.maxTotal)}` },
              { key: 'percentage', title: '%', render: num },
              { key: 'grade', title: 'Grade', render: (v) => v ?? '—' },
              { key: 'outcome', title: 'Result', render: (v) => <Badge value={v} /> },
            ]}
            rows={data.results.map((r) => ({ ...r, id: r.studentId }))}
            empty="No students in this exam."
            actions={
              data.provisional
                ? undefined
                : (row) => (
                    <>
                      <button onClick={() => setPrinting([row])}>Marksheet</button>
                      {numbered && (
                        <button
                          disabled={pdf.busy}
                          onClick={() => downloadPdf(row.studentId, `marksheet-${row.studentCode}.pdf`)}
                        >
                          PDF
                        </button>
                      )}
                    </>
                  )
            }
          />
          {printing && (
            <PrintMarksheets
              client={client}
              context={context}
              exam={exam}
              results={printing}
              close={() => setPrinting(null)}
            />
          )}
        </>
      )}
    </Loaded>
  );
}

// Exam detail ------------------------------------------------------------------------------

function ExamDetail({ client, context, examId, options, scales, back }) {
  const manage = can(context, P.CREATE_EXAMS);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState(manage ? 'papers' : 'marks');
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, `/exams/${examId}`, revision);
  const refresh = (message) => {
    setDialog(null);
    if (message) setNotice(message);
    setRevision((r) => r + 1);
  };
  const action = useAction(refresh);
  return (
    <Loaded resource={resource} what="exam">
      {(exam) => {
        const post = (path, body, message) =>
          action.run(
            () => client.call(`/exams/${exam.id}${path}`, { method: 'POST', body: { version: exam.version, ...body } }),
            message,
          );
        const editablePapers = manage && ['DRAFT', 'MARKS_ENTRY'].includes(exam.status);
        const tabs = [
          ...(manage ? [['papers', 'Papers']] : []),
          ...(exam.status !== 'DRAFT' ? [['marks', 'Marks entry']] : []),
          ...(manage && exam.status !== 'DRAFT' ? [['results', 'Results']] : []),
        ];
        const active = tabs.some(([key]) => key === tab) ? tab : tabs[0]?.[0];
        return (
          <>
            <div className="toolbar">
              <button onClick={back}>← All exams</button>
            </div>
            <section className="panel exam-head">
              <div>
                <h2>
                  {exam.name} <Badge value={exam.status} />
                </h2>
                <p className="muted-note">{STATUS_HELP[exam.status]}</p>
                <Facts
                  items={[
                    ['For', exam.targetName],
                    ['Type', humanize(exam.examType)],
                    ['Dates', `${formatDate(exam.startsOn)} – ${formatDate(exam.endsOn)}`],
                    ['Grading', exam.gradingScaleName ?? 'No grades'],
                    ['Students', exam.studentCount],
                    ['Marks entered', `${exam.marksEntered} / ${exam.studentCount * exam.paperCount}`],
                  ]}
                />
              </div>
              {manage && (
                <div className="exam-actions">
                  {exam.status !== 'PUBLISHED' && <button onClick={() => setDialog({ kind: 'edit' })}>Edit</button>}
                  {exam.status === 'DRAFT' && (
                    <>
                      <button
                        className="primary"
                        disabled={action.busy}
                        onClick={() => post('/status', { status: 'MARKS_ENTRY' }, 'Marks entry is open.')}
                      >
                        Open marks entry
                      </button>
                      <button
                        className="danger"
                        disabled={action.busy}
                        onClick={() =>
                          window.confirm(`Delete the draft exam "${exam.name}"?`) &&
                          action.run(async () => {
                            await client.call(`/exams/${exam.id}`, {
                              method: 'DELETE',
                              body: { version: exam.version },
                            });
                            back();
                          })
                        }
                      >
                        Delete
                      </button>
                    </>
                  )}
                  {exam.status === 'MARKS_ENTRY' && (
                    <button
                      className="primary"
                      disabled={action.busy}
                      onClick={() => post('/status', { status: 'REVIEW' }, 'Marks are locked for review.')}
                    >
                      Send for review
                    </button>
                  )}
                  {exam.status === 'REVIEW' && (
                    <>
                      <button
                        className="primary"
                        disabled={action.busy}
                        onClick={() =>
                          window.confirm('Publish these results? They are frozen once published.') &&
                          post('/publish', {}, 'Results published.')
                        }
                      >
                        Publish results
                      </button>
                      <button
                        disabled={action.busy}
                        onClick={() => post('/status', { status: 'MARKS_ENTRY' }, 'Marks entry reopened.')}
                      >
                        Reopen marks entry
                      </button>
                    </>
                  )}
                  {exam.status === 'PUBLISHED' && (
                    <button className="danger" onClick={() => setDialog({ kind: 'withdraw' })}>
                      Withdraw publication
                    </button>
                  )}
                </div>
              )}
            </section>
            <ErrorLine error={action.error} />
            {notice && <p className="notice">{notice}</p>}
            {tabs.length > 0 && <Tabs tabs={tabs} active={active} onChange={setTab} />}
            {active === 'papers' && (
              <section className="panel">
                {editablePapers && (
                  <div className="toolbar">
                    <span />
                    <button className="primary" onClick={() => setDialog({ kind: 'paper' })}>
                      Add paper
                    </button>
                  </div>
                )}
                <Table
                  columns={[
                    {
                      key: 'subjectName',
                      title: 'Subject',
                      render: (v, r) => (
                        <>
                          {v} {r.mode === 'ONLINE' && <Badge value="ONLINE" />}
                        </>
                      ),
                    },
                    {
                      key: 'examDate',
                      title: 'When',
                      render: (v, r) =>
                        r.mode === 'ONLINE'
                          ? `${formatDateTime(r.opensAt)} – ${formatDateTime(r.closesAt)} · ${r.durationMinutes} min`
                          : v
                            ? `${formatDate(v)}${r.startTime ? ` ${r.startTime}` : ''}`
                            : '—',
                    },
                    { key: 'maxMarks', title: 'Max', render: num },
                    { key: 'passMarks', title: 'Pass', render: num },
                    { key: 'marksEntered', title: 'Marks entered' },
                  ]}
                  rows={exam.papers}
                  empty="No papers yet. Add one paper per subject."
                  actions={
                    manage
                      ? (row) => (
                          <>
                            {row.mode === 'ONLINE' && (
                              <button onClick={() => setDialog({ kind: 'questions', paper: row })}>
                                Questions ({row.questionCount})
                              </button>
                            )}
                            {row.mode === 'ONLINE' && row.attemptCount > 0 && (
                              <button onClick={() => setDialog({ kind: 'attempts', paper: row })}>
                                Attempts ({row.attemptCount})
                              </button>
                            )}
                            {editablePapers && (
                              <button onClick={() => setDialog({ kind: 'paper', paper: row })}>Edit</button>
                            )}
                            {editablePapers && row.marksEntered === 0 && row.attemptCount === 0 && (
                              <button
                                className="danger"
                                disabled={action.busy}
                                onClick={() =>
                                  action.run(
                                    () =>
                                      client.call(`/exams/${exam.id}/papers/${row.id}`, {
                                        method: 'DELETE',
                                        body: { version: row.version },
                                      }),
                                    'Paper removed.',
                                  )
                                }
                              >
                                Remove
                              </button>
                            )}
                          </>
                        )
                      : undefined
                  }
                />
              </section>
            )}
            {active === 'marks' && (
              <section className="panel">
                <Sheets client={client} exam={exam} onChanged={refresh} />
              </section>
            )}
            {active === 'results' && (
              <section className="panel">
                <Results client={client} context={context} exam={exam} />
              </section>
            )}
            {dialog?.kind === 'edit' && (
              <ExamForm
                client={client}
                context={context}
                options={options}
                scales={scales}
                exam={exam}
                close={() => setDialog(null)}
                saved={refresh}
              />
            )}
            {dialog?.kind === 'paper' && (
              <PaperForm
                client={client}
                options={options}
                exam={exam}
                paper={dialog.paper}
                close={() => setDialog(null)}
                saved={refresh}
              />
            )}
            {dialog?.kind === 'questions' && (
              <PaperQuestions
                client={client}
                exam={exam}
                paper={dialog.paper}
                close={() => setDialog(null)}
                changed={() => setRevision((r) => r + 1)}
              />
            )}
            {dialog?.kind === 'attempts' && (
              <PaperAttempts client={client} exam={exam} paper={dialog.paper} close={() => setDialog(null)} />
            )}
            {dialog?.kind === 'withdraw' && (
              <FormModal
                title="Withdraw publication"
                description="Results go back to review. The published round stays on record as superseded, and its marksheets stop verifying."
                fields={[{ name: 'reason', label: 'Reason', type: 'textarea', max: 500 }]}
                submitLabel="Withdraw"
                close={() => setDialog(null)}
                onSubmit={async ({ reason }) => {
                  await client.call(`/exams/${exam.id}/withdraw`, {
                    method: 'POST',
                    body: { version: exam.version, reason },
                  });
                  refresh('Publication withdrawn. The exam is back in review.');
                }}
              />
            )}
          </>
        );
      }}
    </Loaded>
  );
}

// Exam list --------------------------------------------------------------------------------

function ExamList({ client, context, options, scales, open }) {
  const manage = can(context, P.CREATE_EXAMS);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const query = new URLSearchParams({ page, limit: 20 });
  if (status) query.set('status', status);
  const resource = useResource(client, `/exams?${query}`, revision);
  return (
    <section className="panel">
      <div className="toolbar">
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All exams</option>
          {Object.keys(STATUS_HELP).map((s) => (
            <option key={s} value={s}>
              {humanize(s)}
            </option>
          ))}
        </select>
        {manage && (
          <button className="primary" disabled={!options} onClick={() => setCreating(true)}>
            New exam
          </button>
        )}
      </div>
      <Loaded resource={resource} what="exams">
        {(exams, meta) => (
          <>
            <Table
              columns={[
                { key: 'name', title: 'Exam' },
                { key: 'targetName', title: 'For' },
                { key: 'startsOn', title: 'Starts', render: (v) => formatDate(v) },
                { key: 'paperCount', title: 'Papers' },
                {
                  key: 'marksEntered',
                  title: 'Marks',
                  render: (v, r) => (r.paperCount ? `${v} / ${r.paperCount * r.studentCount}` : '—'),
                },
                { key: 'status', title: 'Status', render: (v) => <Badge value={v} /> },
              ]}
              rows={exams}
              empty={manage ? 'No exams yet. Create one to get started.' : 'No exams with marks for you to enter yet.'}
              actions={(row) => <button onClick={() => open(row.id)}>Open</button>}
            />
            <Pager page={page} setPage={setPage} pagination={meta?.pagination} />
          </>
        )}
      </Loaded>
      {creating && options && (
        <ExamForm
          client={client}
          context={context}
          options={options}
          scales={scales}
          close={() => setCreating(false)}
          saved={() => {
            setCreating(false);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </section>
  );
}

export function ExamsPage({ client, context }) {
  const options = useAcademicOptions(client, context);
  const [scalesRevision, setScalesRevision] = useState(0);
  const scalesResource = useResource(client, '/exams/grading-scales', scalesRevision);
  const scales = scalesResource?.payload?.data ?? [];
  const manage = can(context, P.CREATE_EXAMS);
  const aiEnabled = context.modules?.ai_questions === 'ENABLED';
  const [tab, setTab] = useState('exams');
  const [examId, setExamId] = useState(null);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Exams & results</h1>
          <p>Set papers and online tests, enter marks, review and publish results, and print marksheets.</p>
        </div>
      </header>
      {examId ? (
        <ExamDetail
          client={client}
          context={context}
          examId={examId}
          options={options ?? { sessions: [], standards: [], courses: [], batches: [], subjects: [] }}
          scales={scales}
          back={() => setExamId(null)}
        />
      ) : (
        <>
          <Tabs
            tabs={[
              ['exams', 'Exams'],
              ...(manage ? [['bank', 'Question bank']] : []),
              ...(manage && aiEnabled ? [['ai', 'AI drafts']] : []),
              ['scales', 'Grading scales'],
            ]}
            active={tab}
            onChange={setTab}
          />
          {tab === 'exams' && (
            <ExamList client={client} context={context} options={options} scales={scales} open={setExamId} />
          )}
          {tab === 'bank' && manage && <QuestionBank client={client} options={options} />}
          {tab === 'ai' && manage && aiEnabled && <AiQuestionDrafts client={client} options={options} />}
          {tab === 'scales' && (
            <GradingScales client={client} manage={manage} onSaved={() => setScalesRevision((r) => r + 1)} />
          )}
        </>
      )}
    </>
  );
}
