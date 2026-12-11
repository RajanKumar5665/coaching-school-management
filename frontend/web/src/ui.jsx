import React, { useEffect, useRef, useState } from 'react';

import { formatDate, formatPaise, humanize, rupeesToPaise } from './format.js';

export function useResource(client, path, revision = 0) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    client
      .call(path, { signal: controller.signal })
      .then((payload) => !controller.signal.aborted && setResult({ path, revision, payload }))
      .catch((error) => !controller.signal.aborted && setResult({ path, revision, error }));
    return () => controller.abort();
  }, [client, path, revision]);
  return path && result?.path === path && result.revision === revision ? result : null;
}

export function Modal({ title, close, children, locked, wide }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={wide ? 'wide' : undefined}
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

export function Badge({ value }) {
  if (!value) return '—';
  return <span className={'badge ' + String(value).toLowerCase()}>{humanize(value)}</span>;
}

export const cell = {
  date: (value) => formatDate(value),
  paise: (value) => formatPaise(value),
  status: (value) => <Badge value={value} />,
};

export function Table({ columns, rows, actions, empty = 'Nothing here yet.' }) {
  if (!rows?.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col">
                {c.title}
              </th>
            ))}
            {actions && <th scope="col">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id ?? row.studentId ?? index}>
              {columns.map((c) => (
                <td key={c.key}>{c.render ? c.render(row[c.key], row) : (row[c.key] ?? '—')}</td>
              ))}
              {actions && (
                <td>
                  <div className="actions">{actions(row)}</div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, setPage, pagination }) {
  if (!pagination || (pagination.totalPages <= 1 && page === 1)) return null;
  return (
    <footer className="pager">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {page} of {pagination.totalPages} · {pagination.totalItems} records
      </span>
      <button disabled={page >= pagination.totalPages} onClick={() => setPage(page + 1)}>
        Next
      </button>
    </footer>
  );
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([key, title]) => (
        <button
          key={key}
          role="tab"
          aria-selected={active === key}
          className={active === key ? 'active' : ''}
          onClick={() => onChange(key)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}

export function Facts({ items }) {
  return (
    <dl className="facts">
      {items.map(([title, value]) => (
        <React.Fragment key={title}>
          <dt>{title}</dt>
          <dd>{value ?? '—'}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

export function Loading({ what }) {
  return (
    <p className="empty" role="status">
      Loading {what}…
    </p>
  );
}

export function ErrorLine({ error }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {typeof error === 'string' ? error : error.message}
    </p>
  );
}

/** Renders loading / error / content for a useResource result. */
export function Loaded({ resource, what, children }) {
  if (!resource) return <Loading what={what} />;
  if (resource.error) return <ErrorLine error={resource.error} />;
  return children(resource.payload.data, resource.payload.meta);
}

function FieldInput({ field, value, onChange, values }) {
  const common = { id: field.name, name: field.name, required: !field.optional, disabled: field.disabled };
  switch (field.type) {
    case 'select':
      return (
        <select {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">{field.placeholder ?? `Select ${field.label.toLowerCase()}`}</option>
          {(field.optionsFor ? field.optionsFor(values) : field.options).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'textarea':
      return (
        <textarea
          {...common}
          maxLength={field.max ?? 1000}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'checkbox':
      return (
        <input
          type="checkbox"
          id={field.name}
          disabled={field.disabled}
          checked={Boolean(value)}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case 'checkboxes':
      return (
        <div className="checks">
          {field.options.map((o) => (
            <label key={o.value} className="checkbox">
              <input
                type="checkbox"
                checked={(value ?? []).includes(o.value)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...(value ?? []), o.value] : (value ?? []).filter((v) => v !== o.value))
                }
              />{' '}
              {o.label}
            </label>
          ))}
        </div>
      );
    case 'rupees':
      return (
        <input
          {...common}
          inputMode="decimal"
          placeholder="0.00"
          pattern="\d{1,9}(\.\d{1,2})?"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    default:
      return (
        <input
          {...common}
          type={field.type ?? 'text'}
          maxLength={field.type === 'date' || field.type === 'number' ? undefined : (field.max ?? 200)}
          min={field.min}
          pattern={field.pattern}
          placeholder={field.placeholder}
          max={field.type === 'number' || field.type === 'date' ? field.max : undefined}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

export function Fields({ fields, values, setValue }) {
  const change = (name, value) => {
    setValue(name, value);
    for (const f of fields) if (f.resetOn === name) setValue(f.name, '');
  };
  return fields
    .filter((f) => !f.visible || f.visible(values))
    .map((field) =>
      field.type === 'checkbox' ? (
        <label key={field.name} className="checkbox">
          <FieldInput
            field={field}
            value={values[field.name]}
            values={values}
            onChange={(v) => change(field.name, v)}
          />{' '}
          {field.label}
        </label>
      ) : (
        <label key={field.name} htmlFor={field.name}>
          <span className="field-label">
            {field.label}
            {field.optional && <small className="optional">Optional</small>}
          </span>
          <FieldInput
            field={field}
            value={values[field.name]}
            values={values}
            onChange={(v) => change(field.name, v)}
          />
          {field.help && <small className="help">{field.help}</small>}
        </label>
      ),
    );
}

/** Converts form strings to API values: rupees -> paise, numbers, and drops empty optional fields. */
export function toPayload(fields, values) {
  const body = {};
  for (const field of fields) {
    if (field.visible && !field.visible(values)) continue;
    const value = values[field.name];
    if (value === '' || value === undefined || value === null) continue;
    if (field.type === 'rupees') {
      const paise = rupeesToPaise(value);
      if (paise === null) throw new Error(`${field.label}: enter an amount like 1500 or 1500.50.`);
      body[field.name] = paise;
    } else if (field.type === 'number') {
      body[field.name] = Number(value);
    } else {
      body[field.name] = value;
    }
  }
  return body;
}

/**
 * A modal form: onSubmit(payload) may throw; its message is shown and the form stays open. lead and children
 * render extra controls before and after the fields.
 */
export function FormModal({
  title,
  fields,
  initial = {},
  submitLabel = 'Save',
  description,
  onSubmit,
  close,
  children,
  lead,
}) {
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const setValue = (name, value) => setValues((current) => ({ ...current, [name]: value }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(toPayload(fields, values), values);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} close={close} locked={busy}>
      <form className="editor" onSubmit={submit}>
        {description && <p>{description}</p>}
        {lead?.(values, setValue)}
        <Fields fields={fields} values={values} setValue={setValue} />
        {children?.(values, setValue)}
        <ErrorLine error={error} />
        <button className="primary" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </form>
    </Modal>
  );
}

/** Runs an action with busy/error state; a task may return the success message itself. */
export function useAction(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(task, message) {
    setBusy(true);
    setError('');
    try {
      const result = await task();
      onDone?.(typeof result === 'string' ? result : message);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

/**
 * A guided form in steps: [{ title, fields, intro? }]. Each step is checked by the browser (required,
 * pattern, type) before moving on; the last step is a review of everything entered. onSubmit(payload,
 * values) may throw (the message is shown); what it returns is handed to success(result, again), which
 * replaces the form with a result view (again() restarts with an empty form).
 */
export function StepFormModal({ title, steps, initial = {}, submitLabel = 'Save', onSubmit, success, close }) {
  const [values, setValues] = useState(initial);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const fields = steps.flatMap((s) => s.fields);
  const review = step === steps.length;
  const setValue = (name, value) => setValues((current) => ({ ...current, [name]: value }));

  async function next(event) {
    event.preventDefault();
    setError('');
    if (!review) {
      if (!event.currentTarget.reportValidity()) return;
      setStep(step + 1);
      return;
    }
    setBusy(true);
    try {
      setResult({ value: await onSubmit(toPayload(fields, values), values) });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  const again = () => {
    setValues(initial);
    setStep(0);
    setResult(null);
  };
  const shown = (f) => !f.visible || f.visible(values);
  const show = (f) => {
    const v = values[f.name];
    if (v === undefined || v === '' || v === null || v === false) return null;
    if (f.type === 'checkbox') return 'Yes';
    if (f.type === 'select') {
      const list = f.optionsFor ? f.optionsFor(values) : f.options;
      return list.find((o) => o.value === v)?.label ?? v;
    }
    if (f.type === 'date') return formatDate(v);
    return String(v);
  };

  return (
    <Modal title={title} close={close} locked={busy} wide>
      {result ? (
        success(result.value, again)
      ) : (
        <form className="editor wizard" onSubmit={next}>
          <ol className="wizard-steps" aria-label="Steps">
            {[...steps.map((s) => s.title), 'Review'].map((t, i) => (
              <li key={t} className={i === step ? 'current' : i < step ? 'done' : ''}>
                <span className="wizard-num">{i < step ? '✓' : i + 1}</span>
                {t}
              </li>
            ))}
          </ol>
          {review ? (
            <dl className="wizard-review">
              {steps.map((s, i) => {
                const rows = s.fields
                  .filter(shown)
                  .map((f) => [f.label, show(f)])
                  .filter(([, v]) => v);
                return (
                  <div key={s.title}>
                    <dt>
                      {s.title}
                      <button type="button" className="link" onClick={() => setStep(i)} disabled={busy}>
                        Edit
                      </button>
                    </dt>
                    {rows.length ? (
                      rows.map(([k, v]) => (
                        <dd key={k}>
                          <span>{k}</span> {v}
                        </dd>
                      ))
                    ) : (
                      <dd className="muted">Nothing entered</dd>
                    )}
                  </div>
                );
              })}
            </dl>
          ) : (
            <>
              {steps[step].intro && <p className="muted">{steps[step].intro}</p>}
              <Fields fields={steps[step].fields} values={values} setValue={setValue} />
            </>
          )}
          <ErrorLine error={error} />
          <footer>
            {step > 0 && (
              <button type="button" disabled={busy} onClick={() => setStep(step - 1)}>
                Back
              </button>
            )}
            <button className="primary" disabled={busy}>
              {busy ? 'Saving…' : review ? submitLabel : 'Continue'}
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}

/**
 * A freshly made invitation link ({ url, expiresAt, email, fullName }): copy it or share it on WhatsApp.
 * The link is shown once; making a new one replaces it.
 */
export function InviteLink({ link, who }) {
  const [copied, setCopied] = useState(false);
  const message = `Hi ${link.fullName ?? ''}, here is your link to set your password${who ? ` for ${who}` : ''}: ${link.url}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <section className="invite-link" aria-label="Invitation link">
      <div className="invite-head">
        <strong>Invitation link ready</strong>
        <small>
          For {link.email} · valid until {formatDate(link.expiresAt)}. Only the newest link works.
        </small>
      </div>
      <div className="invite-url">
        <input readOnly value={link.url} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
        <button type="button" className="primary" onClick={copy}>
          {copied ? 'Copied ✓' : 'Copy link'}
        </button>
      </div>
      <a
        className="button whatsapp"
        href={`https://wa.me/?text=${encodeURIComponent(message)}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        Share on WhatsApp
      </a>
    </section>
  );
}
