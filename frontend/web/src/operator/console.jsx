import React, { useEffect, useState } from 'react';
import { createSession, request } from './api.js';
import { Dashboard } from './dashboard.jsx';
import { Icon, LogoMark, PlatformIllustration } from './icons.jsx';
import { createAction, navigation, navigationGroups, rowActions } from './navigation.js';
import { OnboardPage, SetupPage } from './onboarding.jsx';
import { Table, count, date, display, label } from './ui.jsx';
import './styles.css';

const invoiceColumns = {
  invoiceNumber: 'Invoice',
  amountPaise: 'Amount',
  provider: 'Method',
  status: 'Status',
  createdAt: 'Recorded',
};
const orderColumns = {
  planCode: 'Plan',
  billingMonths: 'Months',
  amountPaise: 'Amount',
  status: 'Status',
  invoiceNumber: 'Invoice',
  createdAt: 'Created',
};

function Fields({ fields, values, change }) {
  return fields.map(({ name, label: title, type, options, optional }) => {
    const value = values[name] ?? '';
    return (
      <label key={name} className={type === 'checkbox' ? 'checkbox' : ''}>
        {type === 'checkbox' ? (
          <>
            <input type="checkbox" checked={Boolean(value)} onChange={(event) => change(name, event.target.checked)} />{' '}
            {title}
          </>
        ) : (
          <>
            {title}
            {type === 'select' ? (
              <select value={value} required onChange={(event) => change(name, event.target.value)}>
                <option value="">Select {title.toLowerCase()}</option>
                {options.map((option) => (
                  <option key={option.id ?? option} value={option.id ?? option}>
                    {option.name ?? option}
                  </option>
                ))}
              </select>
            ) : type === 'textarea' || type === 'json' ? (
              <textarea
                value={value}
                required={name !== 'resolutionNote'}
                onChange={(event) => change(name, event.target.value)}
              />
            ) : (
              <input
                type={type}
                value={value}
                required={!optional}
                autoComplete={type === 'password' ? 'off' : undefined}
                min={type === 'number' ? 0 : undefined}
                onChange={(event) => change(name, event.target.value)}
              />
            )}
          </>
        )}
      </label>
    );
  });
}

function Modal({ title, close, children, locked }) {
  const dialog = React.useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" aria-label="Close" disabled={locked} onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

function Editor({ action, client, close, saved, open }) {
  const steps = action.steps || [action.fields || []];
  const [step, setStep] = useState(0);
  const [values, setValues] = useState(() =>
    Object.fromEntries(
      steps
        .flat()
        .map(({ name, type }) => [
          name,
          type === 'json'
            ? JSON.stringify(action.defaults?.[name] ?? {}, null, 2)
            : (action.defaults?.[name] ?? (type === 'checkbox' ? false : '')),
        ]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  async function submit(event) {
    event.preventDefault();
    if (step < steps.length - 1) {
      setStep(step + 1);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = { ...action.body };
      for (const { name, type } of steps.flat()) {
        if (action.omit?.includes(name)) continue;
        const value = values[name];
        body[name] = type === 'json' ? JSON.parse(value) : type === 'number' ? Number(value) : value;
      }
      const path = typeof action.path === 'function' ? action.path(values) : action.path;
      const prepared = action.prepare ? await action.prepare(body, client) : body;
      const response = await client.call(path, { method: action.method || 'POST', body: prepared });
      const dns = response.data?.dnsInstructions ?? response.data?.domain?.dnsInstructions;
      const dnsCheck = response.data?.dnsCheck;
      const createdCode = response.data?.institute?.code;
      const createdId = response.data?.institute?.id;
      const provisioning = response.data?.provisioningStatus;
      saved(response.message, Boolean(dns || dnsCheck || createdCode));
      if (dns || dnsCheck || createdCode) setResult({ dns, dnsCheck, createdCode, createdId, provisioning });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={action.label} close={close} locked={busy}>
      {result ? (
        <div className="editor">
          {result.createdCode && (
            <p>
              Institute created with code <strong>{result.createdCode}</strong>.
            </p>
          )}
          {result.provisioning && result.provisioning !== 'ACTIVE' && (
            <p role="alert" className="error">
              Provisioning did not finish ({label(result.provisioning)}). Open Database on the institute to retry.
            </p>
          )}
          {result.createdId && open && (
            <section className="checklist" aria-label="Set up the institute">
              <h3>Finish setting up</h3>
              <p>The owner gets an activation email. You can prepare the institute now or later from its row.</p>
              <ol>
                {[
                  [
                    'Add branches',
                    'Campuses beyond the main branch',
                    { label: 'Branches', branches: '/institutes/' + result.createdId },
                  ],
                  [
                    'Choose modules',
                    'What the institute can use',
                    { label: 'Modules', modules: '/institutes/' + result.createdId + '/modules' },
                  ],
                  [
                    'Connect integrations',
                    'WhatsApp, SMS, email and payments',
                    { label: 'Integrations', integrations: '/institutes/' + result.createdId },
                  ],
                ].map(([title, hint, next]) => (
                  <li key={title}>
                    <span>
                      <strong>{title}</strong>
                      <small>{hint}</small>
                    </span>
                    <button type="button" onClick={() => open(next)}>
                      Open
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {result.dnsCheck && <p>{result.dnsCheck.verified ? 'DNS verified.' : 'DNS verification is pending.'}</p>}
          {result.dns && (
            <dl>
              {Object.entries(result.dns)
                .filter(([, record]) => record)
                .map(([type, record]) => (
                  <React.Fragment key={type}>
                    <dt>{record.type || type.toUpperCase()}</dt>
                    <dd>
                      <code>
                        {record.name || record.host} → {record.value || record.target}
                      </code>
                    </dd>
                  </React.Fragment>
                ))}
            </dl>
          )}
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      ) : (
        <form className="editor" onSubmit={submit}>
          {steps.length > 1 && (
            <p className="step">
              Step {step + 1} of {steps.length} · {action.stepTitles?.[step]}
            </p>
          )}
          {action.description && <p>{action.description}</p>}
          {!steps[step].length && <p>Confirm this action to apply the change.</p>}
          <Fields
            fields={steps[step]}
            values={values}
            change={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
          />
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <footer>
            {step > 0 && (
              <button type="button" onClick={() => setStep(step - 1)} disabled={busy}>
                Back
              </button>
            )}
            <button className="primary" disabled={busy}>
              {busy ? 'Saving…' : step < steps.length - 1 ? 'Continue' : action.label}
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}

function useResource(client, path, revision = 0) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    client
      .call(path, { signal: controller.signal })
      .then((payload) => {
        if (!controller.signal.aborted) setResult({ path, revision, payload });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ path, revision, error });
      });
    return () => controller.abort();
  }, [client, path, revision]);
  return path && result?.path === path && result.revision === revision ? result : null;
}

function Pager({ page, setPage, pagination }) {
  if (!pagination || (pagination.totalPages <= 1 && page === 1)) return null;
  return (
    <footer className="pager">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
        Previous
      </button>
      <span>Page {page}</span>
      <button disabled={page >= pagination.totalPages} onClick={() => setPage(page + 1)}>
        Next
      </button>
    </footer>
  );
}

function InvoiceHistory({ action, client, close }) {
  const [page, setPage] = useState(1);
  const resource = useResource(client, action.history + '?page=' + page);
  return (
    <Modal close={close} title={action.label}>
      {!resource ? (
        <p role="status" className="empty">
          Loading {action.label.toLowerCase()}…
        </p>
      ) : resource.error ? (
        <p role="alert" className="error">
          {resource.error.message}
        </p>
      ) : (
        <>
          <Table columns={action.columns === 'orders' ? orderColumns : invoiceColumns} rows={resource.payload.data} />
          <Pager page={page} setPage={setPage} pagination={resource.payload.meta?.pagination} />
        </>
      )}
    </Modal>
  );
}

function PlanUsage({ action, client, close }) {
  const resource = useResource(client, action.usage);
  const usage = resource?.payload?.data;
  const rows = usage
    ? [
        { key: 'students', metric: 'Students', used: usage.students.used, limit: usage.students.limit },
        { key: 'teachers', metric: 'Teachers', used: usage.teachers.used, limit: usage.teachers.limit },
      ]
    : [];
  return (
    <Modal close={close} title={action.label}>
      {!resource ? (
        <p role="status" className="empty">
          Loading plan usage…
        </p>
      ) : resource.error ? (
        <p role="alert" className="error">
          {resource.error.message}
        </p>
      ) : !usage ? (
        <p className="empty">This institute has no subscription.</p>
      ) : (
        <div className="editor">
          <p>
            {usage.planCode} · {display('status', usage.status)} · {usage.isEntitled ? 'Entitled' : 'Not entitled'} ·
            Ends {display('endsAt', usage.endsAt)} · Grace until {display('graceEndsAt', usage.graceEndsAt)}
          </p>
          <Table columns={{ metric: 'Limit', used: 'Used', limit: 'Allowed' }} rows={rows} />
          <p>Custom domains: {display('customDomainAllowed', usage.customDomainAllowed)}</p>
        </div>
      )}
    </Modal>
  );
}

function InstituteQr({ action, client, close, saved }) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const resource = useResource(client, action.details, revision);
  const qr = resource?.payload?.data.qr;

  async function rotate() {
    setBusy(true);
    setError('');
    try {
      const response = await client.call(action.details + '/qr/rotate', { method: 'POST' });
      setRevision((current) => current + 1);
      setConfirm(false);
      saved(response.message, true);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal close={close} title={action.label} locked={busy}>
      <div className="editor">
        {!resource && <p role="status">Loading registration QR…</p>}
        {(error || resource?.error) && (
          <p className="error" role="alert">
            {error || resource.error.message}
          </p>
        )}
        {qr && (
          <>
            <img className="qr" src={qr.qrDataUrl} alt="Institute registration QR code" width="200" height="200" />
            <a download="registration-qr.png" href={qr.qrDataUrl}>
              Download QR
            </a>
            {confirm ? (
              <>
                <p>Rotate this code to invalidate previously shared QR codes.</p>
                <button className="primary" disabled={busy} onClick={rotate}>
                  {busy ? 'Rotating…' : 'Confirm rotation'}
                </button>
                <button disabled={busy} onClick={() => setConfirm(false)}>
                  Cancel rotation
                </button>
              </>
            ) : (
              <button onClick={() => setConfirm(true)}>Rotate registration code</button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
function Facts({ items }) {
  return (
    <dl className="facts">
      {items.map(([title, value]) => (
        <React.Fragment key={title}>
          <dt>{title}</dt>
          <dd>{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

// Mode, health, schema and provisioning state of an institute's tenant store. Never shows the URL.
function DatabasePanel({ action, client, close }) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [rotating, setRotating] = useState(false);
  const database = useResource(client, action.database + '/database', revision);
  const job = useResource(client, action.database + '/provisioning', revision);
  const instituteId = action.database.split('/').pop();

  async function run(task, done) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      setMessage(done);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  const reverify = () =>
    run(() => client.call(action.database + '/database/reverify', { method: 'POST' }), 'Re-verified.');
  const retry = () =>
    run(() => client.call(action.database + '/provisioning/retry', { method: 'POST' }), 'Provisioning retried.');
  const rotate = (event) => {
    event.preventDefault();
    const connectionString = new FormData(event.currentTarget).get('connectionUrl');
    run(async () => {
      const { data } = await client.call('/database-connections/verify', {
        method: 'POST',
        body: { connectionString, purpose: 'ROTATE', instituteId },
      });
      await client.call(action.database + '/database/rotate', {
        method: 'POST',
        body: { verificationToken: data.verificationToken },
      });
      setRotating(false);
    }, 'Credentials rotated.');
  };

  const db = database?.payload?.data;
  const provisioning = job?.payload?.data;
  return (
    <Modal close={close} title="Database" locked={busy}>
      <div className="editor">
        {!database || !job ? (
          <p className="empty" role="status">
            Loading database status…
          </p>
        ) : database.error ? (
          <p role="alert" className="error">
            {database.error.message}
          </p>
        ) : (
          <>
            <Facts
              items={[
                ['Mode', display('mode', db.mode)],
                ['Status', display('status', db.status)],
                ['Health', db.healthy ? 'Reachable' : 'Not reachable'],
                ['Schema version', db.schemaVersion ?? '—'],
                ['Credential version', count.format(db.credentialVersion)],
                ['Last verified', display('lastVerifiedAt', db.lastVerifiedAt)],
                ['Provisioning', provisioning ? display('status', provisioning.status) : '—'],
                ...(provisioning?.lastErrorCode
                  ? [['Last error', <code key="e">{provisioning.lastErrorCode}</code>]]
                  : []),
              ]}
            />
            {message && (
              <p className="notice" role="status">
                {message}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button disabled={busy} onClick={reverify}>
                Re-verify
              </button>
              {provisioning && provisioning.status !== 'ACTIVE' && (
                <button className="primary" disabled={busy} onClick={retry}>
                  Retry provisioning
                </button>
              )}
              {db.mode === 'DEDICATED' && !rotating && (
                <button disabled={busy} onClick={() => setRotating(true)}>
                  Rotate credentials
                </button>
              )}
            </div>
            {rotating && (
              <form onSubmit={rotate}>
                <label>
                  New connection URL for the same database (write-only)
                  <input type="password" name="connectionUrl" autoComplete="off" required maxLength={1000} />
                </label>
                <div className="actions">
                  <button className="primary" disabled={busy}>
                    Verify and rotate
                  </button>
                  <button type="button" disabled={busy} onClick={() => setRotating(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// Per-institute module switches; "coming soon" modules cannot be enabled (enforced by the API too).
function ModulesPanel({ action, client, close, saved }) {
  const resource = useResource(client, action.modules);
  const [changes, setChanges] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const modules = resource?.payload?.data ?? [];
  async function save(event) {
    event.preventDefault();
    const list = Object.entries(changes).map(([moduleCode, enabled]) => ({
      moduleCode,
      state: enabled ? 'ENABLED' : 'DISABLED',
    }));
    if (!list.length) return close();
    setBusy(true);
    setError('');
    try {
      const response = await client.call(action.modules, { method: 'PUT', body: { modules: list } });
      saved(response.message);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal close={close} title="Modules" locked={busy}>
      {!resource ? (
        <p className="empty" role="status">
          Loading modules…
        </p>
      ) : resource.error ? (
        <p role="alert" className="error">
          {resource.error.message}
        </p>
      ) : (
        <form className="editor" onSubmit={save}>
          {modules.map((module) => {
            const comingSoon = module.catalogState === 'COMING_SOON';
            const enabled = changes[module.moduleCode] ?? module.state === 'ENABLED';
            return (
              <label key={module.moduleCode} className="checkbox">
                <input
                  type="checkbox"
                  disabled={comingSoon || busy}
                  checked={!comingSoon && enabled}
                  onChange={(event) => setChanges({ ...changes, [module.moduleCode]: event.target.checked })}
                />{' '}
                {module.name}
                {comingSoon && <small> · coming soon</small>}
              </label>
            );
          })}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save modules'}
          </button>
        </form>
      )}
    </Modal>
  );
}

// Onboarding checklist for one institute: progress is evaluated live from its data; the vendor decides
// which items are required (the institute's Super Admin dashboard shows progress against these).
function ChecklistPanel({ action, client, close }) {
  const [revision, setRevision] = useState(0);
  const [changes, setChanges] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const resource = useResource(client, action.checklist, revision);
  const checklist = resource?.payload?.data;
  async function save(event) {
    event.preventDefault();
    const requirements = Object.entries(changes).map(([itemCode, isRequired]) => ({ itemCode, isRequired }));
    if (!requirements.length) return close();
    setBusy(true);
    setError('');
    try {
      const response = await client.call(action.checklist, { method: 'PUT', body: { requirements } });
      setChanges({});
      setMessage(response.message);
      setRevision((r) => r + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal close={close} title="Setup checklist" locked={busy}>
      {!resource ? (
        <p className="empty" role="status">
          Loading checklist…
        </p>
      ) : resource.error ? (
        <p role="alert" className="error">
          {resource.error.message}
        </p>
      ) : (
        <form className="editor" onSubmit={save}>
          <p>
            <strong>
              {checklist.requiredDone} of {checklist.requiredTotal} required steps done
            </strong>
            {checklist.complete && ' · setup complete'}
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Status</th>
                <th scope="col">Required</th>
              </tr>
            </thead>
            <tbody>
              {checklist.items.map((item) => (
                <tr key={item.code}>
                  <td>
                    {item.title}
                    <small className="muted" style={{ display: 'block' }}>
                      {item.hint}
                      {item.completedBy === 'VENDOR' ? ' · done by Northstar' : ''}
                    </small>
                  </td>
                  <td className={'health ' + (item.done ? 'good' : 'checking')}>
                    {item.done ? '✓ Done' : '○ Not done'}
                  </td>
                  <td>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={changes[item.code] ?? item.required}
                        onChange={(e) => setChanges({ ...changes, [item.code]: e.target.checked })}
                      />{' '}
                      <span className="visually-hidden">Require {item.title}</span>
                      {item.required !== item.requiredByDefault && <small className="muted">custom</small>}
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {message && (
            <p className="notice" role="status">
              {message}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy || !Object.keys(changes).length}>
            {busy ? 'Saving…' : 'Save required steps'}
          </button>
        </form>
      )}
    </Modal>
  );
}

const branchTypes = ['SCHOOL', 'COACHING'];
const optional = (value) => (value?.trim() ? value.trim() : null);

// An institute's branches (campuses). The default branch always exists and cannot be deactivated (API rule).
function BranchesPanel({ action, client, close }) {
  const path = action.branches + '/branches';
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(null); // null | 'new' | branch
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const resource = useResource(client, path, revision);
  const branches = resource?.payload?.data ?? [];

  async function run(task, done) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      setMessage(done);
      setEditing(null);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    const contact = { address: optional(form.address), phone: optional(form.phone), email: optional(form.email) };
    if (editing === 'new') {
      run(
        () =>
          client.call(path, {
            method: 'POST',
            body: { code: form.code, name: form.name, branchType: form.branchType, ...contact },
          }),
        'Branch added.',
      );
    } else {
      run(
        () =>
          client.call(path + '/' + editing.id, {
            method: 'PATCH',
            body: { version: editing.version, name: form.name, ...contact },
          }),
        'Branch updated.',
      );
    }
  }

  const toggle = (branch) =>
    run(
      () =>
        client.call(path + '/' + branch.id, {
          method: 'PATCH',
          body: { version: branch.version, status: branch.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
        }),
      branch.status === 'ACTIVE' ? 'Branch deactivated.' : 'Branch activated.',
    );

  const current = editing && editing !== 'new' ? editing : {};
  return (
    <Modal close={close} title="Branches" locked={busy}>
      <div className="editor">
        {!resource ? (
          <p className="empty" role="status">
            Loading branches…
          </p>
        ) : resource.error ? (
          <p role="alert" className="error">
            {resource.error.message}
          </p>
        ) : editing ? (
          <form className="editor flush" onSubmit={submit}>
            <h3>{editing === 'new' ? 'Add branch' : 'Edit ' + editing.name}</h3>
            {editing === 'new' && (
              <>
                <label>
                  Code
                  <input
                    name="code"
                    required
                    pattern="[A-Za-z0-9][A-Za-z0-9-]{1,19}"
                    title="2–20 letters, digits or hyphens"
                    maxLength={20}
                  />
                </label>
                <label>
                  Type
                  <select name="branchType" required defaultValue="">
                    <option value="">Select type</option>
                    {branchTypes.map((type) => (
                      <option key={type} value={type}>
                        {label(type)}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              Name
              <input name="name" required minLength={2} maxLength={120} defaultValue={current.name} />
            </label>
            <label>
              Address (optional)
              <textarea name="address" maxLength={500} defaultValue={current.address ?? ''} />
            </label>
            <label>
              Phone (optional)
              <input name="phone" type="tel" maxLength={20} defaultValue={current.phone ?? ''} />
            </label>
            <label>
              Email (optional)
              <input name="email" type="email" maxLength={254} defaultValue={current.email ?? ''} />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button type="button" disabled={busy} onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                {busy ? 'Saving…' : editing === 'new' ? 'Add branch' : 'Save branch'}
              </button>
            </footer>
          </form>
        ) : (
          <>
            {message && (
              <p className="notice" role="status">
                {message}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <Table
              columns={{ name: 'Branch', code: 'Code', branchType: 'Type', status: 'Status', isDefault: 'Default' }}
              rows={branches}
              actions={(branch) => [
                <button key="edit" disabled={busy} onClick={() => setEditing(branch)}>
                  Edit
                </button>,
                !branch.isDefault && (
                  <button key="toggle" disabled={busy} onClick={() => toggle(branch)}>
                    {branch.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </button>
                ),
              ]}
            />
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => setEditing('new')}>
                ＋ Add branch
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

const channelTitles = { WHATSAPP: 'WhatsApp', SMS: 'SMS', EMAIL: 'Email', PAYMENTS: 'Payments' };
const acronyms = new Set(['api', 'id', 'sid', 'dlt']);
// phoneNumberId -> 'Phone number ID', apiKey -> 'API key'.
const fieldTitle = (name) =>
  name
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .split(' ')
    .map((word) => (acronyms.has(word) ? word.toUpperCase() : word))
    .join(' ')
    .replace(/^./, (c) => c.toUpperCase());

// Provider credentials per channel. Secrets are write-only: the API returns only their names, and a blank
// secret field keeps the stored value (same provider). Saving asks for password + code (recent auth).
function IntegrationsPanel({ action, client, close }) {
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(null); // channel being edited
  const [provider, setProvider] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const catalogue = useResource(client, '/institutes/integration-providers');
  const resource = useResource(client, action.integrations + '/integrations', revision);
  const providers = catalogue?.payload?.data;
  const saved = Object.fromEntries((resource?.payload?.data ?? []).map((item) => [item.channel, item]));

  function edit(channel) {
    setEditing(channel);
    setProvider(saved[channel]?.provider ?? providers[channel][0].code);
    setError('');
    setMessage('');
  }

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const spec = providers[editing].find((p) => p.code === provider);
    const existing = saved[editing];
    const settings = Object.fromEntries(spec.settings.map((name) => [name, String(form.get('setting.' + name))]));
    const secrets = Object.fromEntries(
      spec.secrets.map((name) => [name, String(form.get('secret.' + name) || '')]).filter(([, value]) => value),
    );
    setBusy(true);
    setError('');
    try {
      await client.call(action.integrations + '/integrations/' + editing, {
        method: 'PUT',
        body: {
          provider,
          status: form.get('status'),
          settings,
          secrets,
          ...(existing ? { version: existing.version } : {}),
        },
      });
      setMessage(channelTitles[editing] + ' saved.');
      setEditing(null);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const loading = !catalogue || !resource;
  const failure = catalogue?.error || resource?.error;
  const existing = editing && saved[editing];
  const spec = editing && providers[editing].find((p) => p.code === provider);
  const keepsSecrets = existing && existing.provider === provider;

  return (
    <Modal close={close} title="Integrations" locked={busy}>
      <div className="editor">
        {loading ? (
          <p className="empty" role="status">
            Loading integrations…
          </p>
        ) : failure ? (
          <p role="alert" className="error">
            {failure.message}
          </p>
        ) : editing ? (
          <form className="editor flush" onSubmit={submit} autoComplete="off">
            <h3>{channelTitles[editing]}</h3>
            <label>
              Provider
              <select value={provider} onChange={(event) => setProvider(event.target.value)} disabled={busy}>
                {providers[editing].map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {spec.settings.map((name) => (
              <label key={provider + name}>
                {fieldTitle(name)}
                <input
                  name={'setting.' + name}
                  required
                  maxLength={254}
                  defaultValue={keepsSecrets ? (existing.settings[name] ?? '') : ''}
                />
              </label>
            ))}
            {spec.secrets.map((name) => (
              <label key={provider + name}>
                {fieldTitle(name)} (write-only)
                <input
                  name={'secret.' + name}
                  type="password"
                  autoComplete="new-password"
                  maxLength={2000}
                  required={!keepsSecrets}
                  placeholder={keepsSecrets ? 'Stored — leave blank to keep' : ''}
                />
              </label>
            ))}
            <label>
              Status
              <select name="status" defaultValue={existing?.status ?? 'ACTIVE'}>
                <option value="ACTIVE">Active</option>
                <option value="DISABLED">Disabled</option>
              </select>
            </label>
            <p className="muted">
              Secrets are encrypted and never shown again. Messages and payments start using this configuration when
              those modules go live.
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button type="button" disabled={busy} onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save ' + channelTitles[editing]}
              </button>
            </footer>
          </form>
        ) : (
          <>
            {message && (
              <p className="notice" role="status">
                {message}
              </p>
            )}
            <ul className="integration-list">
              {Object.keys(providers).map((channel) => {
                const item = saved[channel];
                const name = item && providers[channel].find((p) => p.code === item.provider)?.name;
                return (
                  <li key={channel}>
                    <span>
                      <strong>{channelTitles[channel]}</strong>
                      <small>
                        {item
                          ? `${name ?? item.provider} · secrets stored: ${item.secretFields.map(fieldTitle).join(', ')}`
                          : 'Not configured'}
                      </small>
                    </span>
                    {item && display('status', item.status)}
                    <button onClick={() => edit(channel)}>{item ? 'Edit' : 'Configure'}</button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

// Asked for by the API session when a credential-changing action needs a fresh password + code.
function ReauthDialog({ onSubmit, onCancel }) {
  function submit(event) {
    event.preventDefault();
    onSubmit(Object.fromEntries(new FormData(event.currentTarget)));
  }
  return (
    <Modal close={onCancel} title="Confirm it's you">
      <form className="editor" onSubmit={submit}>
        <p>
          Changing credentials (database URLs, integration secrets) needs your password and a fresh authenticator code.
        </p>
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" minLength={8} required />
        </label>
        <CodeField />
        <button className="primary">Confirm</button>
      </form>
    </Modal>
  );
}

function CodeField({ label = 'Verification code' }) {
  return (
    <label>
      {label}
      <input
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        title="6-digit code from your authenticator app"
        required
        autoFocus
      />
    </label>
  );
}

// Operator sign-in: password, then a TOTP code. First sign-in enrols an authenticator app (MFA is mandatory).
function SignIn({ onSignIn }) {
  const [stage, setStage] = useState({ name: 'password' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(event, action) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      await action(body);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const signInWithPassword = (event) =>
    run(event, async (body) => {
      const { data } = await request('/auth/login', { method: 'POST', body });
      if (data.mfaRequired) {
        setStage({ name: 'code', challengeToken: data.challengeToken });
        return;
      }
      const { data: setup } = await request('/auth/mfa/setup', { method: 'POST', token: data.accessToken });
      setStage({ name: 'enroll', session: data, setup });
    });

  const verifyCode = (event) =>
    run(event, async ({ code }) => {
      const { data } = await request('/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: stage.challengeToken, code },
      });
      onSignIn(data);
    });

  const confirmEnrollment = (event) =>
    run(event, async ({ code }) => {
      const { data } = await request('/auth/mfa/enable', {
        method: 'POST',
        token: stage.session.accessToken,
        body: { code },
      });
      onSignIn({ ...stage.session, accessToken: data.accessToken });
    });

  const errorLine = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );

  return (
    <main className="sign-in">
      <div className="sign-art">
        <Brand />
        <div className="sign-copy">
          <span className="eyebrow">
            <Icon name="shield" size={16} /> Operator console
          </span>
          <h1>
            Run your <em>education platform.</em>
          </h1>
          <p>Manage schools and coaching institutes, subscriptions and support from one console.</p>
          <ul className="feature-chips">
            <li>
              <Icon name="institutes" size={16} /> Institutes
            </li>
            <li>
              <Icon name="subscriptions" size={16} /> Subscriptions
            </li>
            <li>
              <Icon name="support-tickets" size={16} /> Support
            </li>
          </ul>
        </div>
        <PlatformIllustration />
      </div>
      <div className="sign-panel">
        {stage.name === 'password' && (
          <form onSubmit={signInWithPassword}>
            <h2>Operator sign in</h2>
            <label>
              Email
              <input type="email" name="email" autoComplete="username" required />
            </label>
            <label>
              Password
              <input type="password" name="password" autoComplete="current-password" minLength={8} required />
            </label>
            {errorLine}
            <button className="primary" disabled={busy}>
              {busy ? 'Signing in…' : 'Continue'}
            </button>
          </form>
        )}
        {stage.name === 'code' && (
          <form onSubmit={verifyCode}>
            <h2>Two-step verification</h2>
            <p>Enter the 6-digit code from your authenticator app.</p>
            <CodeField />
            {errorLine}
            <button className="primary" disabled={busy}>
              {busy ? 'Verifying…' : 'Sign in'}
            </button>
            <button type="button" disabled={busy} onClick={() => setStage({ name: 'password' })}>
              Back
            </button>
          </form>
        )}
        {stage.name === 'enroll' && (
          <form onSubmit={confirmEnrollment}>
            <h2>Set up two-step verification</h2>
            <p>Operator accounts require an authenticator app. Scan this code, then enter the 6-digit code it shows.</p>
            <img
              className="mfa-qr"
              src={stage.setup.qrDataUrl}
              alt="Authenticator setup QR code"
              width={180}
              height={180}
            />
            <p>
              Can't scan? Enter this key manually: <code className="mfa-key">{stage.setup.secret}</code>
            </p>
            <CodeField label="Code from the app" />
            {errorLine}
            <button className="primary" disabled={busy}>
              {busy ? 'Confirming…' : 'Turn on and sign in'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

function Brand() {
  return (
    <div className="brand">
      <LogoMark size={42} />
      <div>
        Northstar<small>Operator console</small>
      </div>
    </div>
  );
}

// Pages outside the navigation (all under Institutes): #onboard, #institute/<id> (overview) and
// #setup/<id>[/new] (its setup steps).
const specialPage = () => {
  const hash = location.hash.slice(1);
  if (hash === 'onboard') return { kind: 'onboard' };
  const one = /^(institute|setup)\/([0-9a-f-]{36})(\/new)?$/.exec(hash);
  return one
    ? { kind: 'institute', id: one[2], tab: one[1] === 'institute' ? 'overview' : 'setup', fresh: Boolean(one[3]) }
    : null;
};

/** The institutes list: one row per institute; the whole row opens it. */
function InstituteList({ rows, open }) {
  if (!rows.length) return <p className="empty">No institutes found.</p>;
  return (
    <ul className="institute-list">
      {rows.map((row, index) => (
        <li key={row.id} style={{ animationDelay: Math.min(index, 10) * 35 + 'ms' }}>
          <button type="button" onClick={() => open(row.id)}>
            <span className={'list-avatar ' + row.type.toLowerCase()}>{initials(row.name)}</span>
            <span className="list-main">
              <strong>{row.name}</strong>
              <small>
                <code>{row.code}</code> · {row.type === 'SCHOOL' ? 'School' : 'Coaching'}
                {row.primaryDomain ? ' · ' + row.primaryDomain : ''}
              </small>
            </span>
            <span className="list-plan">
              <strong>{row.planName ?? '—'}</strong>
              <small>{row.subscriptionStatus ? label(row.subscriptionStatus) : 'no plan'}</small>
            </span>
            <span className={'badge ' + row.status.toLowerCase()}>{label(row.status)}</span>
            <span className="list-date">{date.format(new Date(row.createdAt))}</span>
            <span className="list-go" aria-hidden="true">
              <Icon name="arrow" size={16} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Console({ client, operator }) {
  const getPage = () =>
    specialPage()
      ? 'institutes'
      : Object.hasOwn(navigation, location.hash.slice(1))
        ? location.hash.slice(1)
        : 'overview';
  const [page, setPage] = useState(getPage);
  const [special, setSpecial] = useState(specialPage);
  const [number, setNumber] = useState(1);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [action, setAction] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  useEffect(() => {
    function sync() {
      setPage(getPage());
      setSpecial(specialPage());
      setAction(null);
      window.scrollTo({ top: 0 });
      setNumber(1);
      setSearch('');
      setQuery('');
      setNotice('');
    }
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  const config = navigation[page];
  const paged = !['overview', 'settings', 'plans'].includes(page);
  const params = new URLSearchParams({ page: number, limit: 15 });
  if (page === 'institutes' && search) params.set('search', search);
  const path = (config.path || '/' + page) + (paged ? '?' + params : '');
  const resource = useResource(client, special ? null : path, revision);
  const planResource = useResource(
    client,
    ['institutes', 'subscriptions'].includes(page) ? '/subscriptions/plans' : null,
    revision,
  );
  const plans = planResource?.payload?.data?.filter((plan) => plan.isActive);
  const instituteResource = useResource(client, page === 'domains' ? '/institutes?limit=100' : null, revision);
  const institutes = instituteResource?.payload?.data;
  const create = createAction(page, institutes || []);
  const dependency = page === 'institutes' ? planResource : page === 'domains' ? instituteResource : null;
  const navigate = (name) => {
    location.hash = name;
  };
  // Closing a panel reloads the page's data, so the setup page shows what just changed.
  const close = () => {
    setAction(null);
    setRevision((current) => current + 1);
  };
  function saved(message, keepOpen) {
    if (!keepOpen) close();
    setNotice(message);
    setRevision((current) => current + 1);
  }
  async function logout() {
    setSigningOut(true);
    try {
      await client.logout();
    } catch (failure) {
      setError(failure.message);
      setSigningOut(false);
    }
  }
  return (
    <div className="shell">
      <aside>
        <Brand />
        <nav aria-label="Operator navigation">
          {navigationGroups.map((group) => (
            <div className="nav-group" key={group}>
              <p>{group}</p>
              {Object.entries(navigation)
                .filter(([, item]) => item.group === group)
                .map(([key, item]) => (
                  <a key={key} href={'#' + key} aria-current={key === page ? 'page' : undefined}>
                    <Icon name={key} size={19} />
                    {item.title}
                  </a>
                ))}
            </div>
          ))}
        </nav>
        <div className="account">
          <span className="avatar" aria-hidden="true">
            {initials(operator.fullName)}
          </span>
          <div className="who">
            <strong>{operator.fullName}</strong>
            <small>{operator.email}</small>
          </div>
          <div className="account-actions">
            <button disabled={signingOut} onClick={logout}>
              <Icon name="logout" size={16} /> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </aside>
      <main className="workspace">
        {special ? (
          special.kind === 'onboard' ? (
            <OnboardPage client={client} navigate={navigate} />
          ) : (
            <SetupPage
              key={special.id}
              client={client}
              id={special.id}
              tab={special.tab}
              fresh={special.fresh}
              open={setAction}
              navigate={navigate}
              revision={revision}
            />
          )
        ) : (
          <>
            <header className="page-heading">
              <div>
                <h1>{config.title}</h1>
                <p>{config.subtitle}</p>
              </div>
              {create && (
                <button
                  className="primary"
                  disabled={['institutes', 'domains'].includes(page) && !dependency?.payload}
                  onClick={() => (create.wizard ? navigate('onboard') : setAction(create))}
                >
                  <Icon name="plus" size={17} /> {create.label}
                </button>
              )}
            </header>
            {notice && (
              <p className="notice" role="status">
                {notice}
              </p>
            )}
            {(error || dependency?.error) && (
              <p className="error" role="alert">
                {error || dependency.error.message}
              </p>
            )}
            {!resource ? (
              <p className="panel empty" role="status">
                Loading {config.title.toLowerCase()}…
              </p>
            ) : resource.error ? (
              <div className="panel empty">
                <p role="alert">{resource.error.message}</p>
                <button onClick={() => setRevision(revision + 1)}>Try again</button>
              </div>
            ) : page === 'overview' ? (
              <Dashboard
                data={resource.payload.data}
                navigate={navigate}
                refresh={() => setRevision(revision + 1)}
                quickCreate={() => navigate('onboard')}
                operatorName={operator.fullName}
              />
            ) : (
              <section className="panel">
                {page === 'institutes' && (
                  <form
                    className="search"
                    onSubmit={(event) => {
                      event.preventDefault();
                      setNumber(1);
                      setSearch(query.trim());
                    }}
                  >
                    <input
                      aria-label="Search institutes"
                      placeholder="Search by name or code"
                      maxLength={100}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <button>Search</button>
                    {search && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuery('');
                          setSearch('');
                          setNumber(1);
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </form>
                )}
                {page === 'institutes' ? (
                  <InstituteList rows={resource.payload.data} open={(id) => navigate('institute/' + id)} />
                ) : (
                  <Table
                    columns={config.columns}
                    rows={resource.payload.data}
                    actions={
                      page === 'audit-logs'
                        ? undefined
                        : (row) =>
                            rowActions(page, row, plans || []).map((item) => (
                              <button
                                key={item.label}
                                disabled={item.label === 'Change plan' && !plans?.length}
                                onClick={() => (item.setup ? navigate('setup/' + item.setup) : setAction(item))}
                              >
                                {item.label}
                              </button>
                            ))
                    }
                  />
                )}
                <Pager page={number} setPage={setNumber} pagination={resource.payload.meta?.pagination} />
              </section>
            )}
          </>
        )}
        {action &&
          (action.history ? (
            <InvoiceHistory action={action} client={client} close={close} />
          ) : action.usage ? (
            <PlanUsage action={action} client={client} close={close} />
          ) : action.database ? (
            <DatabasePanel action={action} client={client} close={close} />
          ) : action.branches ? (
            <BranchesPanel action={action} client={client} close={close} />
          ) : action.integrations ? (
            <IntegrationsPanel action={action} client={client} close={close} />
          ) : action.checklist ? (
            <ChecklistPanel action={action} client={client} close={close} />
          ) : action.modules ? (
            <ModulesPanel action={action} client={client} close={close} saved={saved} />
          ) : action.details ? (
            <InstituteQr action={action} client={client} close={close} saved={saved} />
          ) : (
            <Editor action={action} client={client} close={close} saved={saved} open={setAction} />
          ))}
      </main>
    </div>
  );
}

/** The operator console (route /operator). Sign-in with password and authenticator code guards every page. */
export function OperatorApp() {
  const [login, setLogin] = useState(null);
  const [reauth, setReauth] = useState(null);
  // A promise the API session awaits; resolved by the dialog, rejected on cancel.
  const requestReauth = () =>
    new Promise((resolve, reject) => {
      setReauth({ resolve, reject });
    });
  return (
    <>
      {login ? (
        <Console client={login.client} operator={login.operator} />
      ) : (
        <SignIn
          onSignIn={(session) =>
            setLogin({ operator: session.operator, client: createSession(session, setLogin, { requestReauth }) })
          }
        />
      )}
      {reauth && (
        <ReauthDialog
          onSubmit={(credentials) => {
            reauth.resolve(credentials);
            setReauth(null);
          }}
          onCancel={() => {
            reauth.reject(new Error('Re-authentication was cancelled.'));
            setReauth(null);
          }}
        />
      )}
    </>
  );
}
