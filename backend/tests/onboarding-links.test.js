import { randomInt, randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne } from '../src/database/query.js';
import { runSeed } from '../src/scripts/seed.js';
import { asOperator, call, operatorLogin, provisionInstitute, runAsOperator } from './helpers/institute-fixture.js';

/**
 * Onboarding with a web address: plan modules on creation (or the operator's own list), reserved web
 * addresses, the public lookup used by /<web-address>, and copyable activation links for the owner
 * (operator, recent re-authentication) and for students (staff who manage students). A new link replaces
 * the old one; activation tells the page where to sign in next.
 */
let operatorToken;
let plans;

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
  return res.body.data;
};
const fails = (res, status, code) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  if (code) expect(res.body.error.code).toBe(code);
};
const tokenOf = (url) => url.split('#token=')[1];
const accept = (token) =>
  request(app).post('/api/v1/auth/invitations/accept').send({ token, password: 'Chosen#Pass2026' });

const payload = (extra = {}) => {
  const slug = `onb-${randomUUID().slice(0, 8)}`;
  return {
    name: 'Onboarding Fictional School',
    type: 'SCHOOL',
    ownerName: 'Fictional Onboarding Owner',
    ownerEmail: `${slug}@example.com`,
    ownerMobile: `9${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road, Test City',
    subscriptionPlanId: plans.STARTER.id,
    subdomain: slug,
    ...extra,
  };
};
const enabledModules = async (instituteId) =>
  ok(await asOperator(operatorToken, 'get', `/institutes/${instituteId}/modules`))
    .filter((m) => m.state === 'ENABLED')
    .map((m) => m.moduleCode ?? m.code)
    .sort();

beforeAll(async () => {
  await runMigrations();
  await runSeed();
  operatorToken = await operatorLogin();
  const list = ok(await asOperator(operatorToken, 'get', '/subscriptions/plans'));
  plans = Object.fromEntries(list.map((p) => [p.code, p]));
});

afterAll(async () => {
  await disconnectDatabase();
});

describe('Modules from the plan', () => {
  it('lists the module catalogue for the onboarding wizard', async () => {
    const catalog = ok(await asOperator(operatorToken, 'get', '/institutes/module-catalog'));
    expect(catalog.length).toBeGreaterThan(5);
    expect(catalog[0]).toEqual(
      expect.objectContaining({ code: expect.any(String), name: expect.any(String), catalogState: expect.any(String) }),
    );
  });

  it('switches on the plan’s modules (released ones only) when no list is given', async () => {
    const catalog = ok(await asOperator(operatorToken, 'get', '/institutes/module-catalog'));
    const released = new Set(catalog.filter((c) => c.catalogState !== 'COMING_SOON').map((c) => c.code));
    const starter = plans.STARTER.features.modules;
    expect(Array.isArray(starter)).toBe(true);

    const created = ok(await asOperator(operatorToken, 'post', '/institutes').send(payload()), 201);
    const enabled = await enabledModules(created.institute.id);
    expect(enabled).toEqual(starter.filter((code) => released.has(code)).sort());
    // A released module outside the Starter plan stays off.
    const extra = [...released].find((code) => !starter.includes(code));
    if (extra) expect(enabled).not.toContain(extra);
  });

  it('uses the operator’s own list instead of the plan’s', async () => {
    const created = ok(
      await asOperator(operatorToken, 'post', '/institutes').send(payload({ modules: ['academics', 'students'] })),
      201,
    );
    expect(await enabledModules(created.institute.id)).toEqual(['academics', 'students']);
  });

  it('refuses web addresses the app itself uses', async () => {
    for (const reserved of ['operator', 'student', 'activate']) {
      fails(await asOperator(operatorToken, 'post', '/institutes').send(payload({ subdomain: reserved })), 400);
    }
  });
});

describe('Web address and owner invitation link', () => {
  let institute;
  let body;

  beforeAll(async () => {
    body = payload({ name: 'Linkfield Fictional School' });
    institute = ok(await asOperator(operatorToken, 'post', '/institutes').send(body), 201).institute;
  });

  it('finds an active institute by its web address, and nothing else', async () => {
    const found = ok(await request(app).get(`/api/v1/public/institutes/${body.subdomain}`));
    expect(found).toEqual({
      code: institute.code,
      name: 'Linkfield Fictional School',
      type: 'SCHOOL',
      webAddress: body.subdomain,
      logoUrl: null,
    });
    fails(await request(app).get('/api/v1/public/institutes/no-such-place-here'), 404, 'NOT_FOUND');
    fails(await request(app).get('/api/v1/public/institutes/Not_Valid!'), 400);
  });

  it('gives the operator a link on the institute’s web address; a new link replaces the old one', async () => {
    const first = ok(await asOperator(operatorToken, 'post', `/institutes/${institute.id}/owner-invitation/link`));
    expect(first.url).toContain(`/${body.subdomain}/activate#token=`);
    expect(first.email).toBe(body.ownerEmail);
    expect(Date.parse(first.expiresAt)).toBeGreaterThan(Date.now());

    const second = ok(await asOperator(operatorToken, 'post', `/institutes/${institute.id}/owner-invitation/link`));
    expect(tokenOf(second.url)).not.toBe(tokenOf(first.url));
    fails(await accept(tokenOf(first.url)), 400, 'INVITATION_INVALID');

    const done = ok(await accept(tokenOf(second.url)));
    expect(done).toEqual({ activated: true, webAddress: body.subdomain, portal: 'staff' });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: body.ownerEmail, password: 'Chosen#Pass2026', portal: 'institute' });
    expect(login.status).toBe(200);

    // Activated: no more links.
    fails(
      await asOperator(operatorToken, 'post', `/institutes/${institute.id}/owner-invitation/link`),
      409,
      'INVALID_STATE_TRANSITION',
    );
    const audit = await runAsOperator(() =>
      queryOne(
        `SELECT count(*)::int AS n FROM edu.audit_logs WHERE institute_id = $1 AND action = 'INVITATION_LINK_ISSUED'`,
        [institute.id],
      ),
    );
    expect(audit.n).toBe(2);
  });

  it('needs a recent password and code re-entry', async () => {
    const other = ok(await asOperator(operatorToken, 'post', '/institutes').send(payload()), 201).institute;
    const sid = JSON.parse(Buffer.from(operatorToken.split('.')[1], 'base64url').toString()).sid;
    await runAsOperator(() =>
      queryOne(`UPDATE edu.user_sessions SET authenticated_at = now() - interval '10 minutes' WHERE id = $1`, [sid]),
    );
    fails(
      await asOperator(operatorToken, 'post', `/institutes/${other.id}/owner-invitation/link`),
      403,
      'REAUTHENTICATION_REQUIRED',
    );
    operatorToken = await operatorLogin();
  });
});

describe('Student invitation link', () => {
  let school;
  let slug;

  beforeAll(async () => {
    school = await provisionInstitute(operatorToken, plans.PROFESSIONAL.id, 'stlink');
    slug = (
      await runAsOperator(() =>
        queryOne(`SELECT slug::text AS slug FROM edu.institutes WHERE id = $1`, [school.instituteId]),
      )
    ).slug;
  });

  it('needs a sign-in first, then gives a student-app link that lands in the student app', async () => {
    const email = `stlink-${randomUUID().slice(0, 8)}@example.com`;
    const student = ok(await call(school, 'post', '/students').send({ fullName: 'Link Fictional', email }), 201);
    fails(await call(school, 'post', `/students/${student.id}/sign-in/link`), 409, 'INVALID_STATE_TRANSITION');

    ok(await call(school, 'post', `/students/${student.id}/sign-in`), 201);
    const link = ok(await call(school, 'post', `/students/${student.id}/sign-in/link`));
    expect(link.url).toContain(`/${slug}/student/activate#token=`);
    expect(link.email).toBe(email);

    expect(ok(await accept(tokenOf(link.url)))).toEqual({ activated: true, webAddress: slug, portal: 'student' });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'Chosen#Pass2026', portal: 'student' });
    expect(login.status).toBe(200);
    fails(await call(school, 'post', `/students/${student.id}/sign-in/link`), 409, 'INVALID_STATE_TRANSITION');
  });

  it('does not reveal students of another institute', async () => {
    const other = await provisionInstitute(operatorToken, plans.PROFESSIONAL.id, 'stlink-other');
    const email = `stlink-${randomUUID().slice(0, 8)}@example.com`;
    const student = ok(await call(school, 'post', '/students').send({ fullName: 'Other Fictional', email }), 201);
    ok(await call(school, 'post', `/students/${student.id}/sign-in`), 201);
    fails(await call(other, 'post', `/students/${student.id}/sign-in/link`), 404, 'NOT_FOUND');
  });
});
