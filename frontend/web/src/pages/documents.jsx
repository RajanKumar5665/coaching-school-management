import React, { useEffect, useState } from 'react';

import { humanize } from '../format.js';
import { Badge, ErrorLine, FormModal, Loaded, Table, Tabs, useAction, useResource } from '../ui.jsx';

const POSITIONS = ['LEFT', 'CENTER', 'RIGHT'].map((value) => ({ value, label: humanize(value) }));

/** Signed preview link for a stored signature or stamp image. */
function AssetImage({ client, asset }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    client
      .call(`/institution/signatures/${asset.id}/file`)
      .then(({ data }) => live && setUrl(data.url))
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
    };
  }, [client, asset.id]);
  return (
    <span className="asset-thumb">{url ? <img src={url} alt={`${humanize(asset.kind)}: ${asset.label}`} /> : '…'}</span>
  );
}

function UploadModal({ client, documents, close, onSaved }) {
  const [file, setFile] = useState(null);
  const fields = [
    {
      name: 'kind',
      label: 'Type',
      type: 'select',
      options: [
        { value: 'SIGNATURE', label: 'Signature' },
        { value: 'STAMP', label: 'Stamp or seal' },
      ],
    },
    { name: 'label', label: 'Name', max: 80, placeholder: 'e.g. Principal signature' },
    { name: 'signerName', label: 'Signed by', max: 120, optional: true, visible: (v) => v.kind === 'SIGNATURE' },
    { name: 'designation', label: 'Designation', max: 80, optional: true, visible: (v) => v.kind === 'SIGNATURE' },
    {
      name: 'allowedDocuments',
      label: 'Can be used on',
      type: 'checkboxes',
      optional: true,
      options: documents.map((d) => ({ value: d.documentType, label: d.name })),
    },
  ];
  return (
    <FormModal
      title="Upload signature or stamp"
      description="Use a clear scan on a white or transparent background: PNG, JPEG or WebP, up to 1 MB."
      fields={fields}
      initial={{ kind: 'SIGNATURE', allowedDocuments: [] }}
      submitLabel="Upload"
      close={close}
      onSubmit={async (payload) => {
        if (!file) throw new Error('Choose an image file.');
        if (file.size > 1024 * 1024) throw new Error('The image must be 1 MB or smaller.');
        const form = new FormData();
        for (const [name, value] of Object.entries(payload)) {
          form.append(name, Array.isArray(value) ? value.join(',') : value);
        }
        form.append('file', file);
        await client.call('/institution/signatures', { method: 'POST', body: form });
        onSaved(`${payload.kind === 'STAMP' ? 'Stamp' : 'Signature'} uploaded.`);
      }}
    >
      {() => (
        <label htmlFor="asset-file">
          Image
          <input
            id="asset-file"
            type="file"
            required
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => setFile(e.target.files[0] ?? null)}
          />
        </label>
      )}
    </FormModal>
  );
}

function EditModal({ client, asset, documents, close, onSaved }) {
  const signature = asset.kind === 'SIGNATURE';
  const fields = [
    { name: 'label', label: 'Name', max: 80 },
    ...(signature
      ? [
          { name: 'signerName', label: 'Signed by', max: 120, optional: true },
          { name: 'designation', label: 'Designation', max: 80, optional: true },
        ]
      : []),
    {
      name: 'allowedDocuments',
      label: 'Can be used on',
      type: 'checkboxes',
      optional: true,
      options: documents.map((d) => ({ value: d.documentType, label: d.name })),
    },
  ];
  return (
    <FormModal
      title={`Edit ${asset.label}`}
      fields={fields}
      initial={{
        label: asset.label,
        signerName: asset.signerName ?? '',
        designation: asset.designation ?? '',
        allowedDocuments: asset.allowedDocuments,
      }}
      close={close}
      onSubmit={async (_payload, values) => {
        const body = { version: asset.version, label: values.label, allowedDocuments: values.allowedDocuments ?? [] };
        if (signature) {
          body.signerName = values.signerName || null;
          body.designation = values.designation || null;
        }
        await client.call(`/institution/signatures/${asset.id}`, { method: 'PATCH', body });
        onSaved('Changes saved.');
      }}
    />
  );
}

function SignaturesTab({ client, documents, onChanged, revision }) {
  const [modal, setModal] = useState(null);
  const resource = useResource(client, '/institution/signatures', revision);
  const action = useAction(onChanged);
  const done = (message) => {
    setModal(null);
    onChanged(message);
  };
  const setStatus = (asset, status) =>
    action.run(
      () =>
        client.call(`/institution/signatures/${asset.id}`, {
          method: 'PATCH',
          body: { version: asset.version, status },
        }),
      status === 'ARCHIVED' ? `${asset.label} archived.` : `${asset.label} restored.`,
    );
  const docName = (code) => documents.find((d) => d.documentType === code)?.name ?? humanize(code);
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h2>Signatures and stamps</h2>
          <p className="help">Choose which documents each one may appear on. Archived images can't be selected.</p>
        </div>
        <button className="primary" onClick={() => setModal({ kind: 'upload' })}>
          Upload
        </button>
      </header>
      <ErrorLine error={action.error} />
      <Loaded resource={resource} what="signatures">
        {(assets) => (
          <Table
            columns={[
              { key: 'id', title: 'Image', render: (_v, row) => <AssetImage client={client} asset={row} /> },
              { key: 'label', title: 'Name' },
              { key: 'kind', title: 'Type', render: humanize },
              {
                key: 'signerName',
                title: 'Signed by',
                render: (v, row) => (v ? `${v}${row.designation ? `, ${row.designation}` : ''}` : '—'),
              },
              {
                key: 'allowedDocuments',
                title: 'Used on',
                render: (v) => (v.length ? v.map(docName).join(', ') : 'Not allowed on any document yet'),
              },
              { key: 'status', title: 'Status', render: (v) => <Badge value={v} /> },
            ]}
            rows={assets}
            empty="No signatures or stamps yet. Upload the principal's or director's signature and the institute stamp."
            actions={(asset) => (
              <>
                {asset.status === 'ACTIVE' && (
                  <button onClick={() => setModal({ kind: 'edit', asset })} disabled={action.busy}>
                    Edit
                  </button>
                )}
                <button
                  disabled={action.busy}
                  onClick={() => setStatus(asset, asset.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')}
                >
                  {asset.status === 'ACTIVE' ? 'Archive' : 'Restore'}
                </button>
              </>
            )}
          />
        )}
      </Loaded>
      {modal?.kind === 'upload' && (
        <UploadModal client={client} documents={documents} close={() => setModal(null)} onSaved={done} />
      )}
      {modal?.kind === 'edit' && (
        <EditModal
          client={client}
          asset={modal.asset}
          documents={documents}
          close={() => setModal(null)}
          onSaved={done}
        />
      )}
    </section>
  );
}

const previewNumber = ({ numberPrefix, includeYear, numberPadding }) =>
  [numberPrefix, includeYear ? String(new Date().getFullYear()) : null, '1'.padStart(Number(numberPadding) || 1, '0')]
    .filter(Boolean)
    .join('/');

function SettingsModal({ client, doc, assets, close, onSaved }) {
  const usable = (kind) =>
    assets
      .filter((a) => a.kind === kind && a.status === 'ACTIVE' && a.allowedDocuments.includes(doc.documentType))
      .map((a) => ({ value: a.id, label: a.signerName ? `${a.label} (${a.signerName})` : a.label }));
  const signatures = usable('SIGNATURE');
  const stamps = usable('STAMP');
  const fields = [
    {
      name: 'numberPrefix',
      label: 'Number prefix',
      max: 12,
      optional: true,
      pattern: '[A-Za-z0-9\\/\\-]{0,12}',
      help: 'Letters, digits, / and - only.',
    },
    { name: 'numberPadding', label: 'Digits in the running number', type: 'number', min: 1, max: 8 },
    { name: 'includeYear', label: 'Include the year in the number', type: 'checkbox' },
    { name: 'resetYearly', label: 'Restart numbering every year', type: 'checkbox' },
    {
      name: 'templateKey',
      label: 'Template',
      type: 'select',
      options: doc.templates.map((t) => ({ value: t, label: humanize(t) })),
    },
    { name: 'showLogo', label: 'Print the institute logo', type: 'checkbox' },
    {
      name: 'signatureId',
      label: 'Signature',
      type: 'select',
      optional: true,
      placeholder: signatures.length ? 'No signature' : 'No signature allowed on this document yet',
      options: signatures,
    },
    {
      name: 'stampId',
      label: 'Stamp',
      type: 'select',
      optional: true,
      placeholder: stamps.length ? 'No stamp' : 'No stamp allowed on this document yet',
      options: stamps,
    },
    {
      name: 'signaturePosition',
      label: 'Signature position',
      type: 'select',
      options: POSITIONS,
      visible: (v) => Boolean(v.signatureId || v.stampId),
    },
    { name: 'footerText', label: 'Footer text', type: 'textarea', max: 300, optional: true },
  ];
  return (
    <FormModal
      title={`${doc.name} settings`}
      fields={fields}
      initial={{
        numberPrefix: doc.numberPrefix ?? '',
        numberPadding: String(doc.numberPadding),
        includeYear: doc.includeYear,
        resetYearly: doc.resetYearly,
        templateKey: doc.templateKey,
        showLogo: doc.showLogo,
        signatureId: doc.signatureId ?? '',
        stampId: doc.stampId ?? '',
        signaturePosition: doc.signaturePosition,
        footerText: doc.footerText ?? '',
      }}
      close={close}
      onSubmit={async (_payload, v) => {
        const body = {
          numberPrefix: (v.numberPrefix ?? '').toUpperCase(),
          numberPadding: Number(v.numberPadding),
          includeYear: Boolean(v.includeYear),
          resetYearly: Boolean(v.resetYearly),
          templateKey: v.templateKey,
          showLogo: Boolean(v.showLogo),
          signatureId: v.signatureId || null,
          stampId: v.stampId || null,
          signaturePosition: v.signaturePosition || 'RIGHT',
          footerText: v.footerText || null,
        };
        if (doc.version) body.version = doc.version;
        await client.call(`/institution/documents/${doc.documentType}`, { method: 'PUT', body });
        onSaved(`${doc.name} settings saved.`);
      }}
    >
      {(values) => (
        <p className="number-preview">
          First number:{' '}
          <strong>{previewNumber({ ...values, numberPrefix: (values.numberPrefix ?? '').toUpperCase() })}</strong>
        </p>
      )}
    </FormModal>
  );
}

function DocumentsTab({ client, documents, revision, onChanged }) {
  const [editing, setEditing] = useState(null);
  const assets = useResource(client, '/institution/signatures', revision);
  const assetName = (id) => assets?.payload?.data.find((a) => a.id === id)?.label ?? '—';
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h2>Document settings</h2>
          <p className="help">
            Numbering, template and signatures for each document. Documents are generated from these settings.
          </p>
        </div>
      </header>
      <Table
        columns={[
          { key: 'name', title: 'Document' },
          { key: 'preview', title: 'First number', render: (v) => <code>{v}</code> },
          { key: 'templateKey', title: 'Template', render: humanize },
          { key: 'signatureId', title: 'Signature', render: (v) => (v ? assetName(v) : '—') },
          { key: 'stampId', title: 'Stamp', render: (v) => (v ? assetName(v) : '—') },
          {
            key: 'saved',
            title: 'Status',
            render: (v) => <Badge value={v ? 'CONFIGURED' : 'DEFAULTS'} />,
          },
        ]}
        rows={documents.map((d) => ({ ...d, id: d.documentType }))}
        actions={(doc) => (
          <button disabled={!assets?.payload} onClick={() => setEditing(doc)}>
            Configure
          </button>
        )}
      />
      {editing && assets?.payload && (
        <SettingsModal
          client={client}
          doc={editing}
          assets={assets.payload.data}
          close={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            onChanged(message);
          }}
        />
      )}
    </section>
  );
}

/** Document settings and the signature/stamp library (owners). */
export function DocumentsPage({ client }) {
  const [tab, setTab] = useState('documents');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const documents = useResource(client, '/institution/documents', revision);
  const changed = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Documents and signatures</h1>
          <p>Set up certificates and ID cards before you issue them.</p>
        </div>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Tabs
        tabs={[
          ['documents', 'Document settings'],
          ['signatures', 'Signatures and stamps'],
        ]}
        active={tab}
        onChange={setTab}
      />
      <Loaded resource={documents} what="document settings">
        {(docs) =>
          tab === 'documents' ? (
            <DocumentsTab client={client} documents={docs} revision={revision} onChanged={changed} />
          ) : (
            <SignaturesTab client={client} documents={docs} revision={revision} onChanged={changed} />
          )
        }
      </Loaded>
    </>
  );
}
