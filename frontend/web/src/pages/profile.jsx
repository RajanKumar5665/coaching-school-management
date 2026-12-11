import React, { useEffect, useState } from 'react';

import { humanize } from '../format.js';
import { isSchool } from '../permissions.js';
import { ErrorLine, Facts, Fields, Loaded, toPayload, useAction, useResource } from '../ui.jsx';

const BOARDS = [
  { value: 'CBSE', label: 'CBSE' },
  { value: 'ICSE', label: 'ICSE' },
  { value: 'STATE_BOARD', label: 'State board' },
  { value: 'OTHER', label: 'Other board' },
  { value: 'NONE', label: 'No affiliation' },
];
const affiliated = (v) => v.affiliationBoard && v.affiliationBoard !== 'NONE';

const optional = (field) => ({ ...field, optional: true });

const CONTACT = [
  { name: 'contactEmail', label: 'Contact email', type: 'email', max: 254 },
  { name: 'contactPhone', label: 'Contact phone', type: 'tel', max: 20, pattern: '[0-9+][0-9 \\-]{6,19}' },
  { name: 'website', label: 'Website', type: 'url', max: 254, placeholder: 'https://' },
  { name: 'address', label: 'Address', type: 'textarea', max: 500 },
  { name: 'city', label: 'City', max: 80 },
  { name: 'state', label: 'State', max: 80 },
  { name: 'pincode', label: 'PIN code', max: 6, pattern: '[1-9][0-9]{5}' },
  { name: 'establishedYear', label: 'Year established', type: 'number', min: 1800, max: 2100 },
].map(optional);

// School-only: affiliation details appear only for the chosen board (and none for "No affiliation").
const SCHOOL = [
  { name: 'affiliationBoard', label: 'Affiliation', type: 'select', options: BOARDS },
  {
    name: 'boardName',
    label: 'Board name',
    max: 120,
    visible: (v) => ['STATE_BOARD', 'OTHER'].includes(v.affiliationBoard),
  },
  { name: 'affiliationNumber', label: 'Affiliation number', max: 40, visible: affiliated },
  { name: 'recognitionNumber', label: 'Recognition number', max: 40 },
  {
    name: 'udiseCode',
    label: 'UDISE code',
    max: 11,
    pattern: '[0-9]{11}',
    help: '11 digits, from the UDISE+ portal.',
  },
  { name: 'principalName', label: 'Principal', max: 120 },
  { name: 'managementName', label: 'Managing trust or society', max: 160 },
].map(optional);

const COACHING = [{ name: 'directorName', label: 'Owner or director', max: 120 }].map(optional);

const SIGNATORY = [
  { name: 'authorizedSignatoryName', label: 'Authorised signatory', max: 120 },
  { name: 'authorizedSignatoryDesignation', label: 'Designation', max: 80 },
].map(optional);

function Logo({ client, profile, onChanged }) {
  const [url, setUrl] = useState(null);
  const action = useAction(onChanged);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (!profile.hasLogo) return undefined;
    client
      .call('/institution/logo')
      .then(({ data }) => live && setUrl(data.url))
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
    };
  }, [client, profile.hasLogo, profile.version]);
  const upload = (file) =>
    action.run(async () => {
      if (file.size > 1024 * 1024) throw new Error('The logo must be 1 MB or smaller.');
      const form = new FormData();
      form.append('file', file);
      await client.call('/institution/logo', { method: 'POST', body: form });
    }, 'Logo saved.');
  return (
    <section className="panel">
      <h2>Logo</h2>
      <div className="logo-row">
        <div className="logo-box">{url ? <img src={url} alt="Institute logo" /> : <span>No logo yet</span>}</div>
        <label className="button">
          {action.busy ? 'Uploading…' : profile.hasLogo ? 'Replace logo' : 'Upload logo'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="visually-hidden"
            disabled={action.busy}
            onChange={(e) => e.target.files[0] && upload(e.target.files[0])}
          />
        </label>
      </div>
      <p className="help">PNG, JPEG or WebP, up to 1 MB. Used on the portal and on documents.</p>
      <ErrorLine error={action.error} />
    </section>
  );
}

function ProfileForm({ client, context, profile, onSaved }) {
  const school = isSchool(context);
  const sections = [
    ['Contact and address', CONTACT],
    school ? ['Affiliation and management', SCHOOL] : ['Management', COACHING],
    ['Authorised signatory', SIGNATORY],
  ];
  const all = sections.flatMap(([, fields]) => fields);
  const [values, setValues] = useState(() =>
    Object.fromEntries(all.map((f) => [f.name, profile[f.name] == null ? '' : String(profile[f.name])])),
  );
  const action = useAction(onSaved);
  const setValue = (name, value) => setValues((current) => ({ ...current, [name]: value }));
  function submit(event) {
    event.preventDefault();
    action.run(async () => {
      const body = toPayload(all, values);
      await client.call('/institution/profile', {
        method: 'PUT',
        body: profile.version ? { ...body, version: profile.version } : body,
      });
    }, 'Profile saved.');
  }
  return (
    <form className="panel profile-form" onSubmit={submit}>
      {sections.map(([title, fields]) => (
        <fieldset key={title}>
          <legend>{title}</legend>
          <div className="form-grid">
            <Fields fields={fields} values={values} setValue={setValue} />
          </div>
        </fieldset>
      ))}
      <ErrorLine error={action.error} />
      <div className="actions">
        <button className="primary" disabled={action.busy}>
          {action.busy ? 'Saving…' : 'Save profile'}
        </button>
      </div>
    </form>
  );
}

/** Institution profile (owners): fields differ for schools and coaching institutes. */
export function ProfilePage({ client, context }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const resource = useResource(client, '/institution/profile', revision);
  const changed = (message) => {
    setNotice(message);
    setRevision((r) => r + 1);
  };
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Institution profile</h1>
          <p>Shown on your portal and printed on certificates, ID cards and receipts.</p>
        </div>
      </header>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Loaded resource={resource} what="the profile">
        {(profile) => (
          <>
            <div className="grid-2">
              <section className="panel">
                <h2>Registered details</h2>
                <Facts
                  items={[
                    ['Name', context.instituteName],
                    ['Code', context.instituteCode],
                    ['Type', humanize(context.instituteType)],
                  ]}
                />
                <p className="help">To change the name or type, contact Northstar support.</p>
              </section>
              <Logo client={client} profile={profile} onChanged={changed} />
            </div>
            <ProfileForm
              key={profile.version ?? 'new'}
              client={client}
              context={context}
              profile={profile}
              onSaved={changed}
            />
          </>
        )}
      </Loaded>
    </>
  );
}
