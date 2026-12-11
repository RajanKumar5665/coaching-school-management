import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { siteAffixes, siteHost, siteUrl as siteLink } from '../site-address.js';
import { Icon } from './icons.jsx';
import { rowActions } from './navigation.js';
import { count, date, money } from './ui.jsx';

// Onboarding an institute is a page of its own (#onboard), one question at a time, with a live preview of
// what is being created. Creating it opens its setup page (#setup/<id>), which checks the new institute for
// real (database, web address, modules) and always shows the one thing to do next. Every institute goes on
// the platform's shared database, kept separate per institute by the server: nothing to connect.

const TYPES = [
  {
    value: 'SCHOOL',
    icon: 'school',
    title: 'School',
    text: 'Classes and sections, report cards, transfer certificates.',
    template: 'classic-school',
  },
  {
    value: 'COACHING',
    icon: 'coaching',
    title: 'Coaching institute',
    text: 'Courses and batches, test series, course certificates.',
    template: 'modern-coaching',
  },
];
const TEMPLATES = [
  ['classic-school', 'Classic', 'Calm and formal, for schools'],
  ['modern-coaching', 'Modern', 'Bold and bright, for coaching'],
  ['minimal-academy', 'Minimal', 'Clean and simple'],
];
const STEPS = [
  { key: 'type', title: 'Type', hint: 'School or coaching' },
  { key: 'institute', title: 'Institute', hint: 'Name and address' },
  { key: 'owner', title: 'Owner', hint: 'Who runs it' },
  { key: 'plan', title: 'Plan & modules', hint: 'What they get' },
  { key: 'address', title: 'Web address', hint: 'Their own link' },
  { key: 'review', title: 'Review', hint: 'Check and create' },
];
const MOBILE = /^[6-9]\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;
const RESERVED = ['operator', 'student', 'exam', 'results', 'activate', 'api', 'assets', 'www', 'app', 'admin'];

const slugify = (name) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
const rupees = (paise) => (paise == null ? '—' : money.format(Number(paise) / 100));
const limit = (value) => (value == null ? 'Unlimited' : count.format(value));
const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';
const siteUrl = (slug, student) => siteLink(slug || 'your-address', student ? '/student' : '');
const planModules = (plan) => (Array.isArray(plan?.features?.modules) ? plan.features.modules : null);

/** Field errors of one step ({} when it can continue). */
function check(key, v, addressState) {
  const e = {};
  if (key === 'type' && !v.type) e.type = 'Choose the kind of institute.';
  if (key === 'institute') {
    if (v.name.trim().length < 2) e.name = 'Enter the institute name.';
    if (v.address.trim().length < 5) e.address = 'Enter the full address (at least 5 characters).';
  }
  if (key === 'owner') {
    if (v.ownerName.trim().length < 2) e.ownerName = 'Enter the owner’s name.';
    if (!EMAIL.test(v.ownerEmail.trim())) e.ownerEmail = 'Enter a valid email address.';
    if (!MOBILE.test(v.ownerMobile.trim())) e.ownerMobile = 'Enter a 10-digit Indian mobile number.';
  }
  if (key === 'plan') {
    if (!v.subscriptionPlanId) e.plan = 'Choose a plan.';
    if (v.customModules && v.modules.length === 0) e.modules = 'Switch on at least one module.';
  }
  if (key === 'address') {
    if (!SLUG.test(v.subdomain)) e.subdomain = 'Use 3–50 lowercase letters, numbers or hyphens.';
    else if (RESERVED.includes(v.subdomain)) e.subdomain = 'This address is reserved. Choose another.';
    else if (addressState === 'taken') e.subdomain = 'Another institute already uses this address.';
  }
  return e;
}

function Field({ label, error, hint, children }) {
  return (
    <label className={'ob-field' + (error ? ' invalid' : '')}>
      <span>{label}</span>
      {children}
      {error ? <small className="ob-error">{error}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

/** Is a web address free? Asks the public lookup the address pages use: 404 means nobody has it. */
function useAddressCheck(slug) {
  const [state, setState] = useState('idle');
  useEffect(() => {
    if (!SLUG.test(slug) || RESERVED.includes(slug)) {
      setState('idle');
      return undefined;
    }
    setState('checking');
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/v1/public/institutes/${slug}`, { signal: controller.signal })
        .then((r) => setState(r.status === 404 ? 'free' : r.ok ? 'taken' : 'idle'))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [slug]);
  return state;
}

function useLoad(client, path, revision = 0) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!path) return undefined;
    let live = true;
    client
      .call(path)
      .then((r) => live && setState({ data: r.data }))
      .catch((error) => live && setState({ error }));
    return () => {
      live = false;
    };
  }, [client, path, revision]);
  return state;
}

/** The onboarding page (#onboard). */
export function OnboardPage({ client, navigate }) {
  const planLoad = useLoad(client, '/subscriptions/plans');
  const catalogLoad = useLoad(client, '/institutes/module-catalog');
  const plans = useMemo(() => (planLoad?.data ?? []).filter((p) => p.isActive), [planLoad]);
  const catalog = catalogLoad?.data ?? [];
  const idempotencyKey = useMemo(() => crypto.randomUUID(), []);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState('forward');
  const [touched, setTouched] = useState(false);
  const [slugEdited, setSlugEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [v, setV] = useState({
    type: '',
    name: '',
    address: '',
    ownerName: '',
    ownerEmail: '',
    ownerMobile: '',
    subscriptionPlanId: '',
    isTrial: true,
    customModules: false,
    modules: [],
    subdomain: '',
    websiteTemplate: 'classic-school',
  });
  const set = (patch) => setV((current) => ({ ...current, ...patch }));
  const addressState = useAddressCheck(v.subdomain);
  const key = STEPS[step].key;
  const errors = touched ? check(key, v, addressState) : {};
  const plan = plans.find((p) => p.id === v.subscriptionPlanId);
  const type = TYPES.find((t) => t.value === v.type);
  const released = catalog.filter((m) => m.catalogState !== 'COMING_SOON');
  const fromPlan = planModules(plan);
  const included = v.customModules
    ? v.modules
    : (fromPlan ?? released.filter((m) => m.defaultState === 'ENABLED').map((m) => m.code)).filter((code) =>
        released.some((m) => m.code === code),
      );
  const moduleName = (code) => catalog.find((m) => m.code === code)?.name ?? code;

  const go = (target) => {
    setDirection(target > step ? 'forward' : 'back');
    setTouched(false);
    setError('');
    setStep(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  function next(event) {
    event?.preventDefault();
    if (Object.keys(check(key, v, addressState)).length) {
      setTouched(true);
      return;
    }
    if (step < STEPS.length - 1) go(step + 1);
    else create();
  }
  async function create() {
    setBusy(true);
    setError('');
    try {
      const { data } = await client.call('/institutes', {
        method: 'POST',
        body: {
          name: v.name.trim(),
          type: v.type,
          address: v.address.trim(),
          ownerName: v.ownerName.trim(),
          ownerEmail: v.ownerEmail.trim().toLowerCase(),
          ownerMobile: v.ownerMobile.trim(),
          subscriptionPlanId: v.subscriptionPlanId,
          isTrial: v.isTrial,
          subdomain: v.subdomain,
          websiteTemplate: v.websiteTemplate,
          databaseMode: 'SHARED',
          ...(v.customModules && { modules: v.modules }),
          idempotencyKey,
        },
      });
      navigate(`setup/${data.institute.id}/new`);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }
  const pickType = (t) => {
    set({ type: t.value, websiteTemplate: t.template });
    setTouched(false);
    setTimeout(() => go(1), 180);
  };
  const toggleModule = (code) =>
    set({ modules: v.modules.includes(code) ? v.modules.filter((c) => c !== code) : [...v.modules, code] });

  if (planLoad?.error || catalogLoad?.error)
    return (
      <p className="panel empty" role="alert">
        {(planLoad?.error ?? catalogLoad.error).message}
      </p>
    );
  if (!planLoad || !catalogLoad) return <p className="panel empty">Preparing onboarding…</p>;

  return (
    <div className="onboard">
      <header className="onboard-head">
        <button type="button" className="ghost" onClick={() => navigate('institutes')}>
          <Icon name="back" size={16} /> All institutes
        </button>
        <div>
          <h1>Onboard a new institute</h1>
          <p>Six short steps. Everything can be changed later.</p>
        </div>
        <div className="onboard-progress" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          <span style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
      </header>

      <div className="onboard-grid">
        <ol className="onboard-rail" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s.key} className={i === step ? 'current' : i < step ? 'done' : ''}>
              <button type="button" disabled={i > step || busy} onClick={() => go(i)}>
                <span className="rail-dot">{i < step ? <Icon name="check" size={14} /> : i + 1}</span>
                <span>
                  <strong>{s.title}</strong>
                  <small>{s.hint}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>

        <form className="onboard-card" onSubmit={next} noValidate>
          <div key={step} className={'onboard-step ' + direction}>
            {key === 'type' && (
              <>
                <h2>What are you onboarding?</h2>
                <p className="lead">This sets up the right structure: classes for schools, courses for coaching.</p>
                <div className="type-cards">
                  {TYPES.map((t) => (
                    <button
                      type="button"
                      key={t.value}
                      className={'type-card' + (v.type === t.value ? ' picked' : '')}
                      onClick={() => pickType(t)}
                    >
                      <span className="type-icon">
                        <Icon name={t.icon} size={28} />
                      </span>
                      <strong>{t.title}</strong>
                      <small>{t.text}</small>
                      <span className="type-go">
                        Choose <Icon name="arrow" size={16} />
                      </span>
                    </button>
                  ))}
                </div>
                {errors.type && <p className="ob-error">{errors.type}</p>}
              </>
            )}

            {key === 'institute' && (
              <>
                <h2>Tell us about the {type?.value === 'COACHING' ? 'coaching institute' : 'school'}</h2>
                <p className="lead">The name appears on their sign-in page, documents and website.</p>
                <Field label="Institute name" error={errors.name}>
                  <input
                    autoFocus
                    value={v.name}
                    maxLength={200}
                    placeholder={v.type === 'COACHING' ? 'e.g. Pinnacle Coaching Centre' : 'e.g. Sunrise Public School'}
                    onChange={(e) =>
                      set({ name: e.target.value, ...(!slugEdited && { subdomain: slugify(e.target.value) }) })
                    }
                  />
                </Field>
                <Field label="Address" error={errors.address} hint="Street, city, state and PIN code.">
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={v.address}
                    onChange={(e) => set({ address: e.target.value })}
                  />
                </Field>
              </>
            )}

            {key === 'owner' && (
              <>
                <h2>Who runs it?</h2>
                <p className="lead">
                  The owner becomes the institute’s super admin. After creating, you get an invitation link to send
                  them; they set their own password. No password is made here.
                </p>
                <Field label="Owner’s full name" error={errors.ownerName}>
                  <input
                    autoFocus
                    value={v.ownerName}
                    maxLength={150}
                    onChange={(e) => set({ ownerName: e.target.value })}
                  />
                </Field>
                <div className="ob-two">
                  <Field label="Email" error={errors.ownerEmail} hint="Their sign-in.">
                    <input
                      type="email"
                      autoComplete="off"
                      value={v.ownerEmail}
                      maxLength={254}
                      onChange={(e) => set({ ownerEmail: e.target.value })}
                    />
                  </Field>
                  <Field label="Mobile number" error={errors.ownerMobile}>
                    <div className="ob-prefix">
                      <span>+91</span>
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={v.ownerMobile}
                        maxLength={10}
                        placeholder="98765 43210"
                        onChange={(e) => set({ ownerMobile: e.target.value.replace(/\D/g, '') })}
                      />
                    </div>
                  </Field>
                </div>
              </>
            )}

            {key === 'plan' && (
              <>
                <h2>Choose a plan</h2>
                <p className="lead">The plan switches on its modules. Need more? Customise them below.</p>
                {plans.length === 0 && <p className="error">No active plans. Create a plan first.</p>}
                <div className="plan-cards">
                  {plans.map((p, i) => (
                    <button
                      type="button"
                      key={p.id}
                      className={'plan-card' + (v.subscriptionPlanId === p.id ? ' picked' : '')}
                      style={{ animationDelay: `${i * 60}ms` }}
                      onClick={() => set({ subscriptionPlanId: p.id, customModules: false, modules: [] })}
                    >
                      <span className="plan-name">{p.name}</span>
                      <span className="plan-price">
                        {rupees(p.monthlyPricePaise)}
                        <small>/month</small>
                      </span>
                      <span className="plan-limits">
                        <span>{limit(p.studentLimit)} students</span>
                        <span>{limit(p.teacherLimit)} teachers</span>
                        <span>{planModules(p)?.length ?? 'Default'} modules</span>
                      </span>
                    </button>
                  ))}
                </div>
                {errors.plan && <p className="ob-error">{errors.plan}</p>}
                {plan && (
                  <section className="module-box">
                    <div className="module-head">
                      <div>
                        <strong>
                          {v.customModules ? 'Custom modules' : `Included in ${plan.name}`} · {included.length}
                        </strong>
                        <small>
                          {v.customModules
                            ? 'Only the modules you tick are switched on.'
                            : 'Switched on automatically. Modules still in development are added when released.'}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() =>
                          set(
                            v.customModules
                              ? { customModules: false, modules: [] }
                              : { customModules: true, modules: included },
                          )
                        }
                      >
                        {v.customModules ? 'Use the plan’s modules' : 'Customise'}
                      </button>
                    </div>
                    {v.customModules ? (
                      <div className="module-grid">
                        {released.map((m) => (
                          <label key={m.code} className={v.modules.includes(m.code) ? 'on' : ''}>
                            <input
                              type="checkbox"
                              checked={v.modules.includes(m.code)}
                              onChange={() => toggleModule(m.code)}
                            />
                            {m.name}
                          </label>
                        ))}
                      </div>
                    ) : (
                      <ul className="chips">
                        {included.map((code) => (
                          <li key={code}>
                            <Icon name="check" size={13} /> {moduleName(code)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {errors.modules && <p className="ob-error">{errors.modules}</p>}
                  </section>
                )}
                <label className="switch">
                  <input type="checkbox" checked={v.isTrial} onChange={(e) => set({ isTrial: e.target.checked })} />
                  <span className="switch-track" aria-hidden="true" />
                  Start with a free trial
                </label>
              </>
            )}

            {key === 'address' && (
              <>
                <h2>Their own web address</h2>
                <p className="lead">
                  Staff and students open the institute at this address. It is made from the name; change it if you
                  like.
                </p>
                <Field label="Web address" error={errors.subdomain}>
                  <div className={'ob-prefix address ' + addressState}>
                    {siteAffixes()[0] && <span>{siteAffixes()[0]}</span>}
                    <input
                      autoFocus
                      value={v.subdomain}
                      maxLength={50}
                      onChange={(e) => {
                        setSlugEdited(true);
                        set({ subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') });
                      }}
                    />
                    {siteAffixes()[1] && <span>{siteAffixes()[1]}</span>}
                    <em className="address-state" role="status">
                      {addressState === 'checking'
                        ? 'Checking…'
                        : addressState === 'free'
                          ? '✓ Available'
                          : addressState === 'taken'
                            ? '✕ Taken'
                            : ''}
                    </em>
                  </div>
                </Field>
                <div className="url-preview">
                  <div>
                    <small>Staff sign-in</small>
                    <code>{siteUrl(v.subdomain)}</code>
                  </div>
                  <div>
                    <small>Student app</small>
                    <code>{siteUrl(v.subdomain, true)}</code>
                  </div>
                </div>
                <fieldset className="template-cards">
                  <legend>Website style</legend>
                  {TEMPLATES.map(([value, title, text]) => (
                    <label key={value} className={v.websiteTemplate === value ? 'picked' : ''}>
                      <input
                        type="radio"
                        name="template"
                        checked={v.websiteTemplate === value}
                        onChange={() => set({ websiteTemplate: value })}
                      />
                      <span className={'template-thumb ' + value} aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <strong>{title}</strong>
                      <small>{text}</small>
                    </label>
                  ))}
                </fieldset>
              </>
            )}

            {key === 'review' && (
              <>
                <h2>Ready to create</h2>
                <p className="lead">Check the details. You can still go back to any step.</p>
                <dl className="ob-review">
                  {[
                    ['Institute', [type?.title, v.name, v.address], 1],
                    ['Owner', [v.ownerName, v.ownerEmail, `+91 ${v.ownerMobile}`], 2],
                    [
                      'Plan',
                      [
                        `${plan?.name ?? '—'} · ${rupees(plan?.monthlyPricePaise)}/month`,
                        v.isTrial ? 'Free trial first' : 'Paid from the start',
                        `${included.length} modules${v.customModules ? ' (custom)' : ''}`,
                      ],
                      3,
                    ],
                    ['Web address', [siteUrl(v.subdomain), siteUrl(v.subdomain, true)], 4],
                  ].map(([title, lines, target]) => (
                    <div key={title}>
                      <dt>
                        {title}
                        <button type="button" className="link" onClick={() => go(target)}>
                          Edit
                        </button>
                      </dt>
                      {lines.map((line) => (
                        <dd key={line}>{line}</dd>
                      ))}
                    </div>
                  ))}
                </dl>
                <p className="ob-db">
                  <Icon name="database" size={16} /> Stored on the platform database, kept separate for this institute
                  by the server. Nothing to connect.
                </p>
              </>
            )}
          </div>

          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {key !== 'type' && (
            <footer className="onboard-actions">
              <button type="button" className="ghost" onClick={() => go(step - 1)} disabled={busy}>
                Back
              </button>
              <button className="primary big" disabled={busy || (key === 'plan' && plans.length === 0)}>
                {busy ? (
                  'Creating…'
                ) : key === 'review' ? (
                  <>
                    <Icon name="rocket" size={18} /> Create institute
                  </>
                ) : (
                  <>
                    Continue <Icon name="arrow" size={16} />
                  </>
                )}
              </button>
            </footer>
          )}
        </form>

        <aside className="onboard-preview" aria-label="Preview">
          <p className="preview-label">Live preview</p>
          <div className="preview-card">
            <div className={'preview-avatar ' + (v.type || 'none').toLowerCase()}>{initials(v.name)}</div>
            <strong className="preview-name">{v.name || 'Institute name'}</strong>
            <span className="preview-type">{type?.title ?? 'School or coaching'}</span>
            <ul>
              <li>
                <Icon name="domains" size={15} /> <span>{siteUrl(v.subdomain).replace(/^https?:\/\//, '')}</span>
              </li>
              <li>
                <Icon name="user" size={15} /> <span>{v.ownerName || 'Owner'}</span>
              </li>
              <li>
                <Icon name="card" size={15} />{' '}
                <span>{plan ? `${plan.name}${v.isTrial ? ' · trial' : ''}` : 'Plan'}</span>
              </li>
              <li>
                <Icon name="modules" size={15} /> <span>{plan ? `${included.length} modules` : 'Modules'}</span>
              </li>
            </ul>
          </div>
          <div className="preview-tip">
            <Icon name="sparkle" size={16} />
            <p>After creating you’ll get the owner’s invitation link and a setup page that shows what to do next.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------
// Setup page (#setup/<id>): real checks, the owner's invitation link, and the next step.
// ------------------------------------------------------------------------------------------------------

function InviteLink({ link }) {
  const [copied, setCopied] = useState(false);
  const message = `Hi ${link.fullName}, your institute is ready on Northstar. Set your password here: ${link.url}`;
  return (
    <div className="invite-link">
      <div className="invite-url">
        <input readOnly value={link.url} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="primary"
          onClick={() =>
            navigator.clipboard.writeText(link.url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          <Icon name="copy" size={15} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="invite-foot">
        <small>
          For {link.email} · valid until {date.format(new Date(link.expiresAt))}. Only the newest link works.
        </small>
        <a
          className="button whatsapp"
          href={`https://wa.me/?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Share on WhatsApp
        </a>
      </div>
    </div>
  );
}

/** Real checks of a new institute: database reachable, web address answering, modules switched on. */
function useChecks(client, id, slug, revision) {
  const [checks, setChecks] = useState(null);
  const run = useCallback(async () => {
    setChecks(null);
    const result = await Promise.all([
      client
        .call(`/institutes/${id}/database`)
        .then(({ data }) => ({
          ok: data.healthy,
          text: data.healthy ? 'Database connected' : `Database not reachable (${data.status.toLowerCase()})`,
        }))
        .catch((e) => ({ ok: false, text: e.message })),
      slug
        ? fetch(`/api/v1/public/institutes/${slug}`)
            .then((r) => ({
              ok: r.ok,
              text: r.ok ? 'Web address is live' : 'Web address is not answering (institute not active?)',
            }))
            .catch(() => ({ ok: false, text: 'Web address check failed' }))
        : { ok: false, text: 'No web address' },
      client
        .call(`/institutes/${id}/modules`)
        .then(({ data }) => {
          const on = data.filter((m) => m.state === 'ENABLED').length;
          return { ok: on > 0, text: `${on} modules switched on` };
        })
        .catch((e) => ({ ok: false, text: e.message })),
    ]);
    setChecks(result);
  }, [client, id, slug]);
  useEffect(() => {
    if (slug) run();
  }, [run, slug, revision]);
  return [checks, run];
}

const humanize = (code = '') =>
  code
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
const ROLE_LABELS = {
  SUPER_ADMIN: 'Owners',
  ADMIN: 'Admins',
  TEACHER: 'Teachers',
  STAFF: 'Staff',
  STUDENT: 'Students',
};

function Facts({ rows }) {
  return (
    <dl className="facts">
      {rows
        .filter(([, value]) => value !== undefined)
        .map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value === null || value === '' ? '—' : value}</dd>
          </div>
        ))}
    </dl>
  );
}

function InfoCard({ icon, title, action, children, className = '', delay = 0 }) {
  return (
    <section className={'info-card ' + className} style={{ animationDelay: delay + 'ms' }}>
      <header>
        <span className="info-icon" aria-hidden="true">
          <Icon name={icon} size={18} />
        </span>
        <h2>{title}</h2>
        {action && (
          <button type="button" className="ghost" onClick={action.onClick}>
            {action.label} <Icon name="arrow" size={14} />
          </button>
        )}
      </header>
      {children}
    </section>
  );
}

const statusBadge = (value) =>
  value ? <span className={'badge ' + String(value).toLowerCase()}>{humanize(value)}</span> : null;
const day = (value) => (value ? date.format(new Date(value)) : null);

/** Everything about one institute on one page, each part with the action that changes it. */
function InstituteOverview({ client, id, data, open, navigate, revision }) {
  const { institute, owners = [], domains = [], subscription, memberCounts = [], qr } = data;
  const modules = useLoad(client, `/institutes/${id}/modules`, revision);
  const branches = useLoad(client, `/institutes/${id}/branches`, revision);
  const catalog = useLoad(client, '/institutes/module-catalog');
  const path = `/institutes/${id}`;
  const names = Object.fromEntries((catalog?.data ?? []).map((m) => [m.code ?? m.moduleCode, m.name]));
  const enabled = (modules?.data ?? []).filter((m) => m.state === 'ENABLED');
  const people = Object.fromEntries(memberCounts.map((m) => [m.role_code, Number(m.count)]));
  return (
    <div className="info-grid">
      <InfoCard icon="institutes" title="Institute" delay={0}>
        <Facts
          rows={[
            ['Code', <code key="c">{institute.code}</code>],
            ['Type', institute.type === 'SCHOOL' ? 'School' : 'Coaching institute'],
            ['Status', statusBadge(institute.status)],
            ['Email', institute.email],
            ['Phone', institute.phone],
            ['Address', institute.address],
            ['Joined', day(institute.createdAt)],
          ]}
        />
      </InfoCard>

      <InfoCard
        icon="user"
        title="Owner"
        delay={50}
        action={{ label: 'Invitation', onClick: () => navigate(`setup/${id}`) }}
      >
        {owners.length ? (
          owners.map((o) => (
            <div className="person" key={o.id}>
              <span className="person-avatar">{initials(o.full_name)}</span>
              <div>
                <strong>{o.full_name}</strong>
                <small>{o.email}</small>
                <small>{o.phone}</small>
              </div>
              {statusBadge(o.member_status)}
            </div>
          ))
        ) : (
          <p className="muted">No owner yet.</p>
        )}
      </InfoCard>

      <InfoCard
        icon="card"
        title="Plan"
        delay={100}
        action={{ label: 'Subscriptions', onClick: () => navigate('subscriptions') }}
      >
        {subscription ? (
          <>
            <p className="plan-line">
              <strong>{subscription.plan_name}</strong>
              <span>{rupees(subscription.monthly_price_paise)}/month</span>
            </p>
            <Facts
              rows={[
                ['Status', statusBadge(subscription.status)],
                ['Trial ends', subscription.trial_ends_at ? day(subscription.trial_ends_at) : undefined],
                ['Renews / ends', day(subscription.ends_at)],
                ['Students', limit(subscription.student_limit)],
                ['Teachers', limit(subscription.teacher_limit)],
                ['Custom domain', subscription.custom_domain_allowed ? 'Allowed' : 'Not in plan'],
              ]}
            />
          </>
        ) : (
          <p className="muted">No subscription.</p>
        )}
      </InfoCard>

      <InfoCard icon="users" title="People" delay={150} className="people-card">
        <div className="people">
          {['STUDENT', 'TEACHER', 'ADMIN', 'SUPER_ADMIN'].map((role) => (
            <div key={role}>
              <strong>{count.format(people[role] ?? 0)}</strong>
              <small>{ROLE_LABELS[role]}</small>
            </div>
          ))}
        </div>
      </InfoCard>

      <InfoCard
        icon="domains"
        title="Web address"
        delay={200}
        className="wide"
        action={{
          label: 'Add domain',
          onClick: () => open(rowActions('institutes', institute).find((a) => a.label === 'Add domain')),
        }}
      >
        <div className="address-links">
          <a href={siteUrl(institute.slug)} target="_blank" rel="noopener noreferrer">
            <small>Staff sign-in</small>
            <span>{siteHost(institute.slug)}</span>
          </a>
          <a href={siteUrl(institute.slug, true)} target="_blank" rel="noopener noreferrer">
            <small>Student app</small>
            <span>{siteHost(institute.slug)}/student</span>
          </a>
        </div>
        {domains.length > 0 && (
          <ul className="domain-list">
            {domains.map((d) => (
              <li key={d.id}>
                <code>{d.domain}</code>
                <small>{d.type === 'CUSTOM' ? 'Custom domain' : 'Platform subdomain'}</small>
                {d.is_primary && <span className="badge active">primary</span>}
                {statusBadge(d.verification_status)}
              </li>
            ))}
          </ul>
        )}
      </InfoCard>

      <InfoCard
        icon="modules"
        title={`Modules${modules?.data ? ` · ${enabled.length} on` : ''}`}
        delay={250}
        className="wide"
        action={{ label: 'Manage', onClick: () => open({ label: 'Modules', modules: `${path}/modules` }) }}
      >
        {!modules ? (
          <p className="muted">Loading…</p>
        ) : enabled.length ? (
          <ul className="chips">
            {enabled.map((m) => (
              <li key={m.moduleCode}>
                <Icon name="check" size={13} /> {names[m.moduleCode] ?? humanize(m.moduleCode)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No modules on.</p>
        )}
      </InfoCard>

      <InfoCard
        icon="branches"
        title="Branches"
        delay={300}
        action={{ label: 'Manage', onClick: () => open({ label: 'Branches', branches: path }) }}
      >
        <ul className="branch-list">
          {(branches?.data ?? []).map((b) => (
            <li key={b.id}>
              <strong>{b.name}</strong>
              <small>{b.address || 'No address yet'}</small>
              {b.isDefault && <span className="badge active">main</span>}
            </li>
          ))}
        </ul>
      </InfoCard>

      <InfoCard
        icon="settings"
        title="Connections"
        delay={350}
        action={{ label: 'Database', onClick: () => open({ label: 'Database', database: path }) }}
      >
        <p className="muted">WhatsApp, SMS, email and payment keys of this institute.</p>
        <button type="button" onClick={() => open({ label: 'Integrations', integrations: path })}>
          <Icon name="link" size={15} /> Integrations
        </button>
      </InfoCard>

      {qr?.qrDataUrl && (
        <InfoCard
          icon="qr"
          title="Registration QR"
          delay={400}
          action={{ label: 'Open', onClick: () => open({ label: 'Registration QR', details: path }) }}
        >
          <img className="qr-thumb" src={qr.qrDataUrl} alt="Registration QR code" width="112" height="112" />
        </InfoCard>
      )}
    </div>
  );
}

/** One institute (#institute/<id>): Overview with all its information, and Setup with the next steps. */
export function SetupPage({ client, id, fresh, tab = 'setup', open, navigate, revision }) {
  const detail = useLoad(client, `/institutes/${id}`, revision);
  const checklist = useLoad(client, `/institutes/${id}/onboarding`, revision);
  const institute = detail?.data?.institute;
  const owner = detail?.data?.owners?.[0];
  const subscription = detail?.data?.subscription;
  const [checks, runChecks] = useChecks(client, id, institute?.slug, revision);
  const [link, setLink] = useState(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [ownerActive, setOwnerActive] = useState(false);

  if (detail?.error) return <p className="panel empty">{detail.error.message}</p>;
  if (!institute || !checklist?.data) return <p className="panel empty">Loading the institute…</p>;

  const items = Object.fromEntries(checklist.data.items.map((i) => [i.code, i]));
  const ownerSignedIn = items.SUPER_ADMIN?.done || ownerActive;
  const checksOk = checks?.every((c) => c.ok);
  const path = `/institutes/${id}`;

  async function makeLink() {
    setLinkBusy(true);
    setLinkError('');
    try {
      const { data } = await client.call(`${path}/owner-invitation/link`, { method: 'POST' });
      setLink(data);
    } catch (failure) {
      if (failure.code === 'INVALID_STATE_TRANSITION') setOwnerActive(true);
      else setLinkError(failure.message);
    } finally {
      setLinkBusy(false);
    }
  }

  // The operator's part of onboarding, in order. The first one not done is "next".
  const steps = [
    { key: 'created', title: 'Institute created', text: `${institute.code} · ${institute.name}`, done: true },
    {
      key: 'checks',
      title: 'Connection check',
      text: checks ? (checksOk ? 'Everything answers.' : 'Something needs attention.') : 'Checking…',
      done: Boolean(checksOk),
      body: (
        <div className="checks">
          {(checks ?? [null, null, null]).map((c, i) => (
            <span key={i} className={'check ' + (c ? (c.ok ? 'good' : 'bad') : 'wait')}>
              {c ? (c.ok ? '✓' : '✕') : '◌'} {c?.text ?? 'Checking…'}
            </span>
          ))}
          <button type="button" className="ghost" onClick={runChecks}>
            <Icon name="pulse" size={15} /> Run again
          </button>
        </div>
      ),
    },
    {
      key: 'owner',
      title: 'Invite the owner',
      text: ownerSignedIn
        ? `${owner?.full_name ?? 'The owner'} has activated their account.`
        : `Send ${owner?.full_name ?? 'the owner'} (${owner?.email ?? 'email'}) the invitation link.`,
      done: ownerSignedIn,
      body: !ownerSignedIn && (
        <>
          {link ? (
            <InviteLink link={link} />
          ) : (
            <button type="button" className="primary" disabled={linkBusy} onClick={makeLink}>
              <Icon name="link" size={16} /> {linkBusy ? 'Creating link…' : 'Create invitation link'}
            </button>
          )}
          {link && (
            <button type="button" className="ghost" disabled={linkBusy} onClick={makeLink}>
              Make a new link
            </button>
          )}
          {linkError && <p className="error">{linkError}</p>}
        </>
      ),
    },
    {
      key: 'modules',
      title: 'Modules',
      text: items.MODULES?.done ? 'Students and academics are on. Add more any time.' : items.MODULES?.hint,
      done: Boolean(items.MODULES?.done),
      action: { label: 'Review modules', target: { label: 'Modules', modules: `${path}/modules` } },
    },
    {
      key: 'branches',
      title: 'Branches',
      text: items.BRANCHES?.done ? 'Every branch has an address and phone.' : items.BRANCHES?.hint,
      done: Boolean(items.BRANCHES?.done),
      action: { label: 'Open branches', target: { label: 'Branches', branches: path } },
    },
    {
      key: 'messaging',
      title: 'Messaging (optional)',
      text: items.INTEGRATIONS?.done
        ? 'A messaging channel is active.'
        : 'WhatsApp, SMS or email for notices and alerts.',
      done: Boolean(items.INTEGRATIONS?.done),
      optional: true,
      action: { label: 'Connect', target: { label: 'Integrations', integrations: path } },
    },
  ];
  const nextKey = steps.find((s) => !s.done && !s.optional)?.key ?? steps.find((s) => !s.done)?.key;
  const ownerItems = checklist.data.items.filter((i) => i.completedBy !== 'VENDOR' && i.code !== 'BRANCHES');
  const doneCount = steps.filter((s) => s.done).length;
  const percent = Math.round((checklist.data.requiredDone / Math.max(1, checklist.data.requiredTotal)) * 100);

  return (
    <div className="setup">
      <header className="onboard-head">
        <button type="button" className="ghost" onClick={() => navigate('institutes')}>
          <Icon name="back" size={16} /> Institutes
        </button>
      </header>

      {fresh && (
        <section className="celebrate" role="status">
          <span className="celebrate-mark" aria-hidden="true">
            <Icon name="rocket" size={26} />
          </span>
          <div>
            <strong>{institute.name} is live</strong>
            <p>The institute, its owner account and its web address are ready. Next: invite the owner.</p>
          </div>
        </section>
      )}

      <section className="setup-hero">
        <div className={'preview-avatar big ' + institute.type.toLowerCase()}>{initials(institute.name)}</div>
        <div className="setup-title">
          <h1>{institute.name}</h1>
          <p>
            <code>{institute.code}</code> · {institute.type === 'SCHOOL' ? 'School' : 'Coaching'} ·{' '}
            {subscription?.plan_name ?? '—'}
            {subscription?.status ? ` (${subscription.status.toLowerCase()})` : ''}
          </p>
          <div className="setup-links">
            <a href={siteUrl(institute.slug)} target="_blank" rel="noopener noreferrer">
              <Icon name="domains" size={15} /> {siteUrl(institute.slug).replace(/^https?:\/\//, '')}
            </a>
            <a href={siteUrl(institute.slug, true)} target="_blank" rel="noopener noreferrer">
              <Icon name="students" size={15} /> Student app
            </a>
          </div>
        </div>
        <div className="hero-side">
          <div className="hero-actions">
            {rowActions('institutes', institute)
              .filter((a) => ['Edit', 'Suspend', 'Activate'].includes(a.label))
              .map((a) => (
                <button
                  key={a.label}
                  type="button"
                  className={a.label === 'Suspend' ? 'danger-soft' : ''}
                  onClick={() => open(a)}
                >
                  {a.label}
                </button>
              ))}
          </div>
          <div className="ring" style={{ '--p': percent }} aria-label={`Setup ${percent}% complete`}>
            <span>
              <strong>{percent}%</strong>
              <small>set up</small>
            </span>
          </div>
        </div>
      </section>

      <nav className="page-tabs" aria-label="Institute pages">
        <a href={`#institute/${id}`} aria-current={tab === 'overview' ? 'page' : undefined}>
          <Icon name="institutes" size={16} /> Overview
        </a>
        <a href={`#setup/${id}`} aria-current={tab === 'setup' ? 'page' : undefined}>
          <Icon name="check" size={16} /> Setup
          <span className="tab-count">
            {doneCount}/{steps.length}
          </span>
        </a>
      </nav>

      {tab === 'overview' ? (
        <InstituteOverview
          client={client}
          id={id}
          data={detail.data}
          open={open}
          navigate={navigate}
          revision={revision}
        />
      ) : (
        <div className="setup-grid">
          <section className="panel journey">
            <header>
              <h2>Your steps</h2>
              <small>
                {doneCount} of {steps.length} done
              </small>
            </header>
            <ol>
              {steps.map((s, i) => (
                <li
                  key={s.key}
                  className={(s.done ? 'done' : s.key === nextKey ? 'next' : '') + (s.optional ? ' optional' : '')}
                  style={{ animationDelay: `${i * 70}ms` }}
                >
                  <span className="journey-dot">{s.done ? <Icon name="check" size={14} /> : i + 1}</span>
                  <div className="journey-body">
                    <div className="journey-title">
                      <strong>{s.title}</strong>
                      {s.key === nextKey && <span className="next-pill">Do this next</span>}
                    </div>
                    <p>{s.text}</p>
                    {s.body}
                    {s.action && (
                      <button
                        type="button"
                        className={s.key === nextKey ? 'primary' : 'ghost'}
                        onClick={() => open(s.action.target)}
                      >
                        {s.action.label} <Icon name="arrow" size={15} />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <aside className="panel owner-side">
            <header>
              <h2>The owner’s part</h2>
              <small>
                {checklist.data.requiredDone} of {checklist.data.requiredTotal} required
              </small>
            </header>
            <p className="muted">
              Once signed in, the owner sees these on their dashboard. They tick themselves as the work gets done.
            </p>
            <ul className="owner-items">
              {ownerItems.map((item) => (
                <li key={item.code} className={item.done ? 'done' : ''}>
                  <span className="owner-dot">{item.done ? '✓' : ''}</span>
                  <span>
                    <strong>{item.title}</strong>
                    <small>
                      {item.hint}
                      {!item.required && ' · optional'}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="ghost"
              onClick={() => open({ label: 'Setup checklist', checklist: `${path}/onboarding` })}
            >
              Choose required steps
            </button>
            <button type="button" className="primary" onClick={() => navigate('onboard')}>
              <Icon name="plus" size={16} /> Onboard another institute
            </button>
          </aside>
        </div>
      )}
    </div>
  );
}
