import React, { useEffect, useRef, useState } from 'react';

import { formatDate, humanize } from '../format.js';
import { isSchool } from '../permissions.js';
import { ErrorLine, Modal, Table, useAction, useResource } from '../ui.jsx';

const DOCUMENT_TYPES = ['BIRTH_CERTIFICATE', 'TRANSFER_CERTIFICATE', 'ID_PROOF', 'MARKSHEET', 'OTHER'];
const MAX_DOCUMENT_MB = 5;

/** Saves a Blob through a temporary link (no pop-up, works after an await). */
export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const formatSize = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function useUpload(client, path, onDone) {
  const action = useAction(onDone);
  const upload = (file, fields, message) =>
    action.run(async () => {
      if (!file) throw new Error('Choose a file first.');
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) if (value) form.append(key, value);
      form.append('file', file);
      await client.call(path, { method: 'POST', body: form });
    }, message);
  return { ...action, upload };
}

function StudentPhoto({ client, studentId, revision, hasPhoto }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (!hasPhoto) return undefined;
    client
      .call(`/students/${studentId}/photo`)
      .then(({ data }) => live && setUrl(data.url))
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
    };
  }, [client, studentId, revision, hasPhoto]);
  return (
    <div className="student-photo">
      {url ? <img src={url} alt="Student" /> : <span aria-hidden="true">No photo</span>}
    </div>
  );
}

/** Photo, documents and ID card for one student (inside the student detail dialog). */
export function StudentFiles({ client, student, manage }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const documents = useResource(client, `/students/${student.id}/documents`, revision);
  const refresh = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };
  const photoInput = useRef(null);
  const photo = useUpload(client, `/students/${student.id}/documents`, refresh);
  const docUpload = useUpload(client, `/students/${student.id}/documents`, (message) => {
    setDocForm({ documentType: 'BIRTH_CERTIFICATE', title: '', file: null });
    setFormKey((k) => k + 1); // remounts the form so the file picker is cleared
    refresh(message);
  });
  const [formKey, setFormKey] = useState(0);
  const [docForm, setDocForm] = useState({ documentType: 'BIRTH_CERTIFICATE', title: '', file: null });
  const misc = useAction(refresh);

  const rows = documents?.payload?.data ?? [];
  const hasPhoto = rows.some((d) => d.documentType === 'PHOTO');
  const others = rows.filter((d) => d.documentType !== 'PHOTO');

  const openDocument = (doc) =>
    misc.run(async () => {
      const { data } = await client.call(`/students/${student.id}/documents/${doc.id}/download`);
      window.open(data.url, '_blank', 'noopener');
      return '';
    });

  return (
    <section className="student-files">
      <div className="photo-row">
        <StudentPhoto client={client} studentId={student.id} revision={revision} hasPhoto={hasPhoto} />
        <div>
          <h4>Photo and ID card</h4>
          {manage ? (
            <div className="actions">
              <input
                ref={photoInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) photo.upload(file, { documentType: 'PHOTO' }, 'Photo saved.');
                }}
              />
              <button disabled={photo.busy} onClick={() => photoInput.current?.click()}>
                {photo.busy ? 'Uploading…' : hasPhoto ? 'Replace photo' : 'Upload photo'}
              </button>
              <button
                disabled={misc.busy}
                onClick={() =>
                  misc.run(async () => {
                    const blob = await client.call(`/students/${student.id}/id-card`, { binary: true });
                    saveBlob(blob, `id-card-${student.studentCode}.pdf`);
                    return 'ID card downloaded.';
                  })
                }
              >
                Download ID card
              </button>
            </div>
          ) : (
            <p className="help">Only staff who manage students can change the photo.</p>
          )}
          <p className="help">JPEG, PNG or WebP, up to {MAX_DOCUMENT_MB} MB. ID cards use JPEG or PNG photos.</p>
          <ErrorLine error={photo.error || misc.error} />
        </div>
      </div>

      <h4>Documents</h4>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Table
        columns={[
          { key: 'title', title: 'Title' },
          { key: 'documentType', title: 'Type', render: humanize },
          { key: 'sizeBytes', title: 'Size', render: formatSize },
          { key: 'createdAt', title: 'Added', render: formatDate },
        ]}
        rows={others}
        actions={(doc) => (
          <>
            <button onClick={() => openDocument(doc)}>Open</button>
            {manage && (
              <button
                onClick={() =>
                  misc.run(async () => {
                    if (!window.confirm(`Remove “${doc.title}”?`)) return '';
                    await client.call(`/students/${student.id}/documents/${doc.id}`, {
                      method: 'DELETE',
                      body: { version: doc.version },
                    });
                    return 'Document removed.';
                  })
                }
              >
                Remove
              </button>
            )}
          </>
        )}
        empty={documents ? (documents.error?.message ?? 'No documents yet.') : 'Loading documents…'}
      />
      {manage && (
        <form
          key={formKey}
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            docUpload.upload(
              docForm.file,
              { documentType: docForm.documentType, title: docForm.title.trim() },
              'Document uploaded.',
            );
          }}
        >
          <label>
            Type
            <select
              value={docForm.documentType}
              onChange={(e) => setDocForm({ ...docForm, documentType: e.target.value })}
            >
              {DOCUMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {humanize(t)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Title (optional)
            <input
              maxLength={120}
              value={docForm.title}
              onChange={(e) => setDocForm({ ...docForm, title: e.target.value })}
            />
          </label>
          <label>
            File (PDF or image)
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => setDocForm({ ...docForm, file: e.target.files?.[0] ?? null })}
            />
          </label>
          <button className="primary" disabled={docUpload.busy || !docForm.file}>
            {docUpload.busy ? 'Uploading…' : 'Upload document'}
          </button>
          <ErrorLine error={docUpload.error} />
        </form>
      )}
    </section>
  );
}

function ImportJob({ job }) {
  return (
    <div className="import-result">
      <p>
        <strong>{job.fileName}</strong> — {humanize(job.status)}
        {job.status === 'COMPLETED' && `: ${job.importedRows} student(s) added.`}
        {job.status === 'FAILED' && ': nothing was imported. Fix the rows below and upload the file again.'}
      </p>
      {job.errors?.length > 0 && (
        <Table
          columns={[
            { key: 'row', title: 'Row', render: (v) => v ?? '—' },
            { key: 'message', title: 'Problem' },
          ]}
          rows={job.errors.map((e, i) => ({ id: i, ...e }))}
        />
      )}
    </div>
  );
}

/** Upload an .xlsx/.csv of students; the import runs in the background and is all-or-nothing. */
export function ImportStudents({ client, context, close, done }) {
  const [file, setFile] = useState(null);
  const [job, setJob] = useState(null);
  const [revision, setRevision] = useState(0);
  const recent = useResource(client, '/students/imports', revision);
  const action = useAction();
  const variant = isSchool(context) ? 'school' : 'coaching';

  useEffect(() => {
    if (!job || job.status === 'COMPLETED' || job.status === 'FAILED') return undefined;
    const timer = setTimeout(async () => {
      try {
        const { data } = await client.call(`/students/imports/${job.id}`);
        setJob(data);
        if (data.status === 'COMPLETED') done(`${data.importedRows} student(s) imported.`, { keepOpen: true });
        if (data.status === 'COMPLETED' || data.status === 'FAILED') setRevision((r) => r + 1);
      } catch (failure) {
        action.setError(failure.message);
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [job, client]);

  return (
    <Modal title="Import students" close={close} wide>
      <ol className="steps">
        <li>
          Download the{' '}
          <button
            className="link"
            onClick={() =>
              action.run(async () => {
                saveBlob(
                  await client.call(`/students/imports/template?variant=${variant}`, { binary: true }),
                  `student-import-${variant}.csv`,
                );
              })
            }
          >
            CSV template
          </button>{' '}
          and fill one student per row. {isSchool(context) ? 'Class and Section' : 'Course and Batch'} must match the
          names in Academics. Dates can be YYYY-MM-DD or DD/MM/YYYY.
        </li>
        <li>Save it as .xlsx or .csv (up to 1,000 students, 2 MB).</li>
        <li>Upload it. If any row has a problem, nothing is imported and every problem is listed.</li>
      </ol>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          action.run(async () => {
            if (!file) throw new Error('Choose a file first.');
            const form = new FormData();
            form.append('file', file);
            const { data } = await client.call('/students/imports', { method: 'POST', body: form });
            setJob(data);
            setFile(null);
            e.target.reset();
          });
        }}
      >
        <label>
          Spreadsheet
          <input
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </label>
        <button
          className="primary"
          disabled={action.busy || !file || (job && !['COMPLETED', 'FAILED'].includes(job.status))}
        >
          {action.busy ? 'Uploading…' : 'Upload and import'}
        </button>
      </form>
      <ErrorLine error={action.error} />
      {job && <ImportJob job={job} />}
      <h4>Recent imports</h4>
      <Table
        columns={[
          { key: 'fileName', title: 'File' },
          { key: 'status', title: 'Status', render: humanize },
          { key: 'importedRows', title: 'Imported' },
          { key: 'createdAt', title: 'Uploaded', render: formatDate },
        ]}
        rows={recent?.payload?.data ?? []}
        actions={(row) => <button onClick={() => setJob(row)}>Details</button>}
        empty="No imports yet."
      />
    </Modal>
  );
}

/** Printable ID cards (A4, ten per page) for every active student of a section or batch. */
export function GroupIdCards({ client, context, options, close }) {
  const school = isSchool(context);
  const groups = school
    ? (options?.sections ?? []).map((s) => ({
        value: s.id,
        label: `${options.standards.find((st) => st.id === s.standardId)?.name ?? ''} – ${s.name}`,
      }))
    : (options?.batches ?? []).map((b) => ({
        value: b.id,
        label: `${options.courses.find((c) => c.id === b.courseId)?.name ?? ''} – ${b.name}`,
      }));
  const [group, setGroup] = useState('');
  const action = useAction();
  return (
    <Modal title="Print ID cards" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          action.run(async () => {
            if (!group) throw new Error(`Choose a ${school ? 'section' : 'batch'}.`);
            const blob = await client.call(`/students/id-cards?${school ? 'sectionId' : 'batchId'}=${group}`, {
              binary: true,
            });
            const label = groups.find((g) => g.value === group)?.label ?? 'group';
            saveBlob(blob, `id-cards-${label.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`);
          });
        }}
      >
        <label>
          {school ? 'Section' : 'Batch'}
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">Choose…</option>
            {groups.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <p className="help">One A4 PDF with ten cards per page, for every active student. Add photos first.</p>
        <ErrorLine error={action.error} />
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={action.busy}>
            {action.busy ? 'Preparing…' : 'Download PDF'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
