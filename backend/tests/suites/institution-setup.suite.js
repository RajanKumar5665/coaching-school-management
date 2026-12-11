import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne, queryRows } from '../../src/database/query.js';
import { readCentral, withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { evaluateChecklist } from '../../src/modules/institution/onboarding.service.js';
import { runSeed } from '../../src/scripts/seed.js';
import { makePdf, makePng } from '../helpers/files.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  runAsOperator,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 4 (organisation setup): institution profile, logo, signatures and stamps, document settings, the
 * onboarding checklist with vendor-controlled requirements, and the role-adaptive dashboard blocks.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineInstitutionSetupSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let coaching;
  let teacher;
  const ids = {};

  const provision = (planId, label, url, type) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url, type)
      : provisionInstitute(operatorToken, planId, label, type);

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const fails = (res, status, code) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (code) expect(res.body.error.code).toBe(code);
    return res.body;
  };

  const upload = (client, path, buffer, fileName, fields = {}) => {
    let req = call(client, 'post', path);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req.attach('file', buffer, { filename: fileName, contentType: 'application/octet-stream' });
  };
  const fetchLink = (url) =>
    request(app)
      .get(url)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  const checklist = async (client) => ok(await call(client, 'get', '/setup-checklist'));
  const item = (list, code) => list.items.find((i) => i.code === code);

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'setupa', env.DEDICATED_MIGRATION_DATABASE_URL, 'SCHOOL');
    coaching = await provision(plans.GROWTH.id, 'setupb', env.DEDICATED_MIGRATION_DATABASE_URL_2, 'COACHING');

    const email = `setup-teacher-${randomUUID().slice(0, 8)}@example.com`;
    ok(
      await call(school, 'post', '/teachers').send({
        fullName: 'Fictional Setup Teacher',
        email,
        permissions: ['academic:mark_student_attendance'],
      }),
      201,
    );
    teacher = { instituteId: school.instituteId, token: await tenantLogin(email) };
  });

  afterAll(disconnectDatabase);

  describe(`institution profile (${mode})`, () => {
    it('starts empty and is readable by every member', async () => {
      expect(ok(await call(school, 'get', '/institution/profile'))).toEqual({
        profileType: 'SCHOOL',
        version: null,
        hasLogo: false,
      });
      expect(ok(await call(teacher, 'get', '/institution/profile')).profileType).toBe('SCHOOL');
    });

    it('saves school affiliation details and enforces the affiliation rules', async () => {
      fails(
        await call(school, 'put', '/institution/profile').send({ affiliationBoard: 'STATE_BOARD' }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'put', '/institution/profile').send({ affiliationBoard: 'NONE', affiliationNumber: 'X1' }),
        400,
        'VALIDATION_ERROR',
      );
      fails(await call(school, 'put', '/institution/profile').send({ udiseCode: '1234' }), 400, 'VALIDATION_ERROR');
      fails(
        await call(school, 'put', '/institution/profile').send({ directorName: 'Not for schools' }),
        400,
        'VALIDATION_ERROR',
      );
      const saved = ok(
        await call(school, 'put', '/institution/profile').send({
          affiliationBoard: 'CBSE',
          affiliationNumber: '2130001',
          udiseCode: '09123456789',
          principalName: 'Fictional Principal',
          contactEmail: 'Office@Fictional-School.in',
          contactPhone: '+91 98100 00001',
          address: 'Fictional School Road',
          city: 'Fictional City',
          pincode: '110001',
          establishedYear: 1998,
        }),
      );
      expect(saved).toMatchObject({
        version: 1,
        affiliationBoard: 'CBSE',
        udiseCode: '09123456789',
        contactEmail: 'office@fictional-school.in',
        hasLogo: false,
      });
      expect(saved).not.toHaveProperty('logoStorageKey');
      ids.profileVersion = saved.version;
    });

    it('requires the current version for later saves (stale writes get 409)', async () => {
      fails(await call(school, 'put', '/institution/profile').send({ city: 'No version' }), 400, 'VALIDATION_ERROR');
      const body = {
        version: ids.profileVersion,
        affiliationBoard: 'CBSE',
        contactEmail: 'office@fictional-school.in',
        contactPhone: '+91 98100 00001',
        address: 'Fictional School Road',
        principalName: 'Fictional Principal',
      };
      const saved = ok(await call(school, 'put', '/institution/profile').send(body));
      expect(saved.version).toBe(ids.profileVersion + 1);
      // A full-form save: fields left out are cleared.
      expect(saved.udiseCode).toBeNull();
      fails(await call(school, 'put', '/institution/profile').send(body), 409, 'STALE_RESOURCE');
      ids.profileVersion = saved.version;
    });

    it('gives coaching institutes their own fields and refuses school-only ones', async () => {
      for (const field of ['affiliationBoard', 'udiseCode', 'principalName']) {
        const value = field === 'affiliationBoard' ? 'CBSE' : field === 'udiseCode' ? '09123456789' : 'Someone';
        fails(await call(coaching, 'put', '/institution/profile').send({ [field]: value }), 400, 'VALIDATION_ERROR');
      }
      const saved = ok(
        await call(coaching, 'put', '/institution/profile').send({
          directorName: 'Fictional Director',
          contactEmail: 'desk@fictional-coaching.in',
          contactPhone: '+91 98100 00002',
          address: 'Fictional Coaching Lane',
        }),
      );
      expect(saved).toMatchObject({ profileType: 'COACHING', directorName: 'Fictional Director', version: 1 });
      expect(saved.affiliationBoard).toBeNull();
    });

    it('lets only profile managers change the profile', async () => {
      fails(await call(teacher, 'put', '/institution/profile').send({ city: 'Teacher city' }), 403);
      fails(await upload(teacher, '/institution/logo', makePng(), 'logo.png'), 403);
      fails(await call(teacher, 'get', '/institution/documents'), 403);
      fails(await call(teacher, 'get', '/institution/signatures'), 403);
      fails(await call(teacher, 'get', '/setup-checklist'), 403);
    });

    it('stores the logo privately and serves it through a signed link', async () => {
      fails(await upload(school, '/institution/logo', makePdf(), 'logo.pdf'), 415, 'UNSUPPORTED_FILE_TYPE');
      const png = makePng({ width: 40, height: 40 });
      const saved = ok(await upload(school, '/institution/logo', png, 'logo.png'), 201);
      expect(saved.hasLogo).toBe(true);
      expect(JSON.stringify(saved)).not.toMatch(/storage|branding\//i);
      const link = ok(await call(school, 'get', '/institution/logo'));
      const file = await fetchLink(link.url);
      expect(file.status).toBe(200);
      expect(Buffer.compare(file.body, png)).toBe(0);
      fails(await call(coaching, 'get', '/institution/logo'), 404, 'NOT_FOUND');
    });
  });

  describe(`signatures, stamps and document settings (${mode})`, () => {
    it('lists only the documents of the institute type, with defaults', async () => {
      const schoolDocs = ok(await call(school, 'get', '/institution/documents'));
      expect(schoolDocs.map((d) => d.documentType)).toEqual([
        'MARKSHEET',
        'TRANSFER_CERTIFICATE',
        'BONAFIDE_CERTIFICATE',
        'CHARACTER_CERTIFICATE',
        'ID_CARD',
      ]);
      expect(schoolDocs[1]).toMatchObject({ saved: false, version: null, templateKey: 'classic' });
      expect(schoolDocs[1].preview).toMatch(/^TC\/\d{4}\/0001$/);
      const coachingDocs = ok(await call(coaching, 'get', '/institution/documents'));
      expect(coachingDocs.map((d) => d.documentType)).toEqual([
        'MARKSHEET',
        'COURSE_COMPLETION_CERTIFICATE',
        'ID_CARD',
      ]);
      fails(
        await call(coaching, 'put', '/institution/documents/TRANSFER_CERTIFICATE').send({ templateKey: 'classic' }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('uploads signatures and stamps with the documents they may appear on', async () => {
      fails(
        await upload(school, '/institution/signatures', makePng(), 's.png', {
          kind: 'STAMP',
          label: 'Bad stamp',
          signerName: 'A stamp has no signer',
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await upload(school, '/institution/signatures', makePng(), 's.png', {
          kind: 'SIGNATURE',
          label: 'Wrong document',
          allowedDocuments: 'COURSE_COMPLETION_CERTIFICATE',
        }),
        400,
        'VALIDATION_ERROR',
      );
      const signature = ok(
        await upload(school, '/institution/signatures', makePng(), 'sign.png', {
          kind: 'SIGNATURE',
          label: 'Principal signature',
          signerName: 'Fictional Principal',
          designation: 'Principal',
          allowedDocuments: 'TRANSFER_CERTIFICATE,MARKSHEET',
        }),
        201,
      );
      expect(signature).toMatchObject({
        kind: 'SIGNATURE',
        status: 'ACTIVE',
        allowedDocuments: ['TRANSFER_CERTIFICATE', 'MARKSHEET'],
        version: 1,
      });
      expect(signature).not.toHaveProperty('storageKey');
      expect(signature).not.toHaveProperty('sha256');
      const stamp = ok(
        await upload(school, '/institution/signatures', makePng(), 'stamp.png', {
          kind: 'STAMP',
          label: 'School stamp',
          allowedDocuments: 'TRANSFER_CERTIFICATE',
        }),
        201,
      );
      ids.signature = signature;
      ids.stamp = stamp;
      const file = await fetchLink(ok(await call(school, 'get', `/institution/signatures/${signature.id}/file`)).url);
      expect(file.status).toBe(200);
      // Another institute cannot see or fetch these assets.
      expect(ok(await call(coaching, 'get', '/institution/signatures'))).toEqual([]);
      fails(await call(coaching, 'get', `/institution/signatures/${signature.id}/file`), 404, 'NOT_FOUND');
      fails(
        await call(coaching, 'patch', `/institution/signatures/${signature.id}`).send({ version: 1, label: 'Mine' }),
        404,
      );
    });

    it('validates the signature and stamp chosen for a document', async () => {
      const path = '/institution/documents/TRANSFER_CERTIFICATE';
      fails(await call(school, 'put', path).send({ templateKey: 'not-a-template' }), 400, 'VALIDATION_ERROR');
      fails(
        await call(school, 'put', path).send({ templateKey: 'classic', signatureId: ids.stamp.id }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'put', '/institution/documents/ID_CARD').send({
          templateKey: 'portrait',
          signatureId: ids.signature.id,
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(await call(school, 'put', path).send({ templateKey: 'classic', numberPrefix: 'T C' }), 400);
      const saved = ok(
        await call(school, 'put', path).send({
          templateKey: 'state-format',
          numberPrefix: 'tc/sa',
          numberPadding: 5,
          signatureId: ids.signature.id,
          stampId: ids.stamp.id,
          signaturePosition: 'LEFT',
        }),
      );
      expect(saved).toMatchObject({
        saved: true,
        version: 1,
        numberPrefix: 'TC/SA',
        signatureId: ids.signature.id,
        stampId: ids.stamp.id,
      });
      expect(saved.preview).toMatch(/^TC\/SA\/\d{4}\/00001$/);
      fails(await call(school, 'put', path).send({ templateKey: 'classic' }), 400, 'VALIDATION_ERROR');
      fails(await call(school, 'put', path).send({ version: 9, templateKey: 'classic' }), 409, 'STALE_RESOURCE');
    });

    it('refuses to archive or withdraw an asset a document uses', async () => {
      const path = `/institution/signatures/${ids.signature.id}`;
      const archive = fails(
        await call(school, 'patch', path).send({ version: 1, status: 'ARCHIVED' }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      expect(archive.message).toContain('transfer certificate');
      fails(
        await call(school, 'patch', path).send({ version: 1, allowedDocuments: ['MARKSHEET'] }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      // Widening is fine; then archiving the unused stamp works once the document no longer uses it.
      const widened = ok(
        await call(school, 'patch', path).send({
          version: 1,
          allowedDocuments: ['TRANSFER_CERTIFICATE', 'MARKSHEET', 'ID_CARD'],
        }),
      );
      expect(widened.version).toBe(2);
      ok(
        await call(school, 'put', '/institution/documents/TRANSFER_CERTIFICATE').send({
          version: 1,
          templateKey: 'classic',
          signatureId: ids.signature.id,
        }),
      );
      const archived = ok(
        await call(school, 'patch', `/institution/signatures/${ids.stamp.id}`).send({ version: 1, status: 'ARCHIVED' }),
      );
      expect(archived.status).toBe('ARCHIVED');
      fails(
        await call(school, 'put', '/institution/documents/TRANSFER_CERTIFICATE').send({
          version: 2,
          templateKey: 'classic',
          stampId: ids.stamp.id,
        }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('records the changes in the institute audit log', async () => {
      const actions = await withRoutedInstituteTransaction(
        { instituteId: school.instituteId, actor: 'test:audit-check' },
        () =>
          queryRows(`SELECT DISTINCT action FROM edu.audit_logs WHERE institute_id = $1 AND action LIKE ANY ($2)`, [
            school.instituteId,
            ['INSTITUTION_%', 'SIGNATURE_%', 'DOCUMENT_%'],
          ]),
      );
      expect(actions.map((r) => r.action).sort()).toEqual([
        'DOCUMENT_SETTINGS_SAVED',
        'INSTITUTION_LOGO_UPLOADED',
        'INSTITUTION_PROFILE_SAVED',
        'SIGNATURE_ASSET_UPDATED',
        'SIGNATURE_ASSET_UPLOADED',
      ]);
    });
  });

  describe(`onboarding checklist (${mode})`, () => {
    it('evaluates every item from real data', async () => {
      const list = await checklist(school);
      expect(list.items.map((i) => i.code)).toEqual([
        'PROFILE',
        'BRANCHES',
        'SUPER_ADMIN',
        'ACADEMIC_SESSION',
        'MODULES',
        'MASTER_DATA',
        'SIGNATURES',
        'DOCUMENT_SETTINGS',
        'INTEGRATIONS',
      ]);
      expect(item(list, 'PROFILE').done).toBe(true); // contact details, address, logo and a board
      expect(item(list, 'SUPER_ADMIN').done).toBe(true); // the owner has signed in
      expect(item(list, 'MODULES')).toMatchObject({ done: true, completedBy: 'VENDOR' });
      expect(item(list, 'ACADEMIC_SESSION').done).toBe(false);
      expect(item(list, 'MASTER_DATA').done).toBe(false);
      expect(item(list, 'SIGNATURES').done).toBe(false); // the only stamp is archived
      expect(item(list, 'DOCUMENT_SETTINGS').done).toBe(false);
      expect(list).toMatchObject({ requiredTotal: 6, complete: false });

      // The coaching profile has no logo yet, so it is not complete.
      expect(item(await checklist(coaching), 'PROFILE').done).toBe(false);
    });

    it('ticks items as the institute finishes them', async () => {
      ok(
        await call(school, 'post', '/academics/sessions').send({
          name: '2026-27',
          startsOn: '2026-04-01',
          endsOn: '2027-03-31',
          isCurrent: true,
        }),
        201,
      );
      const standard = ok(await call(school, 'post', '/academics/standards').send({ name: 'Class 1' }), 201);
      ok(await call(school, 'post', '/academics/sections').send({ standardId: standard.id, name: 'A' }), 201);
      const list = await checklist(school);
      expect(item(list, 'ACADEMIC_SESSION').done).toBe(true);
      expect(item(list, 'MASTER_DATA').done).toBe(true);
    });

    it('lets the vendor decide which items are required', async () => {
      const path = `/institutes/${school.instituteId}/onboarding`;
      const before = ok(await asOperator(operatorToken, 'get', path));
      expect(before.requiredTotal).toBe(6);
      fails(
        await asOperator(operatorToken, 'put', path).send({ requirements: [{ itemCode: 'NOPE', isRequired: true }] }),
        400,
      );
      const after = ok(
        await asOperator(operatorToken, 'put', path).send({
          requirements: [
            { itemCode: 'SIGNATURES', isRequired: true },
            { itemCode: 'MODULES', isRequired: false },
          ],
        }),
      );
      expect(after.requiredTotal).toBe(6);
      expect(item(after, 'SIGNATURES')).toMatchObject({ required: true, requiredByDefault: false });
      expect(item(after, 'MODULES')).toMatchObject({ required: false, requiredByDefault: true });
      // The institute sees the vendor's choice; another institute keeps the defaults.
      expect(item(await checklist(school), 'SIGNATURES').required).toBe(true);
      expect(item(await checklist(coaching), 'SIGNATURES').required).toBe(false);
      // Institutes cannot change requirements, and the vendor change is audited centrally.
      fails(await call(school, 'put', '/setup-checklist').send({ requirements: [] }), 404);
      const audit = await runAsOperator(() =>
        queryOne(
          `SELECT count(*)::int AS n FROM edu.audit_logs WHERE institute_id = $1 AND action = 'ONBOARDING_REQUIREMENTS_CHANGED'`,
          [school.instituteId],
        ),
      );
      expect(audit.n).toBeGreaterThan(0);
      fails(await asOperator(operatorToken, 'get', '/institutes/00000000-0000-4000-8000-000000000000/onboarding'), 404);
      fails(await asOperator(school.token, 'get', path), 401);
    });

    it('lets institutes read only the channel and status of their integrations', async () => {
      ok(
        await asOperator(operatorToken, 'put', `/institutes/${school.instituteId}/integrations/PAYMENTS`).send({
          provider: 'RAZORPAY',
          settings: { keyId: 'rzp_test_fictional' },
          secrets: { keySecret: 'fictional-secret-value', webhookSecret: 'fictional-webhook-value' },
        }),
      );
      const visible = await readCentral(school.instituteId, () =>
        queryRows(`SELECT institute_id, channel, status FROM edu.institute_integrations`),
      );
      expect(visible.every((r) => r.institute_id === school.instituteId)).toBe(true);
      await expect(
        readCentral(school.instituteId, () => queryRows(`SELECT secret_ciphertext FROM edu.institute_integrations`)),
      ).rejects.toThrow(/not permitted/);
      await expect(
        readCentral(school.instituteId, () => queryRows(`SELECT settings FROM edu.institute_integrations`)),
      ).rejects.toThrow(/not permitted/);
    });

    it('evaluates the checklist rules by institute type', () => {
      const tenant = {
        profile: { address: 'a', contactPhone: 'p', contactEmail: 'e', logoContentType: 'image/png' },
        active_branches: 1,
        incomplete_branches: 0,
        current_sessions: 1,
        sections: 0,
        batches: 2,
        signatures: 1,
        stamps: 1,
        configured_documents: ['MARKSHEET', 'COURSE_COMPLETION_CERTIFICATE', 'ID_CARD'],
      };
      const central = {
        owner_signed_in: true,
        enabled_modules: ['students', 'academics'],
        active_channels: ['EMAIL'],
        requirements: {},
      };
      const coachingList = evaluateChecklist('COACHING', tenant, central);
      expect(coachingList.items.every((i) => i.done)).toBe(true);
      expect(coachingList.complete).toBe(true);
      // The same facts for a school: no board, no sections, and school documents not configured.
      const schoolList = evaluateChecklist('SCHOOL', tenant, central);
      expect(schoolList.items.filter((i) => !i.done).map((i) => i.code)).toEqual([
        'PROFILE',
        'MASTER_DATA',
        'DOCUMENT_SETTINGS',
      ]);
      expect(schoolList.complete).toBe(false);
    });
  });

  describe(`dashboard (${mode})`, () => {
    const keys = async (client, branchId) => {
      let req = call(client, 'get', '/dashboard');
      if (branchId) req = req.set('X-Branch-Id', branchId);
      return ok(await req).blocks;
    };

    it('shows the owner setup progress, trends and work lists', async () => {
      const blocks = await keys(school);
      for (const key of [
        'setup',
        'session',
        'admissionTrend',
        'strength',
        'attendanceTrend',
        'collectionTrend',
        'overdueInvoices',
        'recentAdmissions',
        'recentActivity',
      ]) {
        expect(blocks, key).toHaveProperty(key);
      }
      expect(blocks.setup).toMatchObject({ complete: false });
      expect(blocks.setup.pending.every((i) => i.required && !i.done)).toBe(true);
      expect(blocks.session).toMatchObject({ name: '2026-27' });
      expect(blocks.admissionTrend).toHaveLength(12);
      expect(blocks.collectionTrend).toHaveLength(6);
      // One branch: nothing to compare.
      expect(blocks).not.toHaveProperty('branchStrength');
    });

    it('omits setup, finance and activity blocks for a teacher', async () => {
      const blocks = await keys(teacher);
      for (const key of ['setup', 'collectionTrend', 'overdueInvoices', 'recentActivity', 'admissionTrend']) {
        expect(blocks, key).not.toHaveProperty(key);
      }
      expect(JSON.stringify(blocks)).not.toMatch(/amount_paise|balance_paise/);
    });

    it('compares branches for "All branches" and scopes counts to a selected branch', async () => {
      const branch = ok(
        await call(school, 'post', '/branches').send({ code: 'EAST', name: 'East Campus', branchType: 'SCHOOL' }),
        201,
      );
      const [main] = ok(await call(school, 'get', '/branches')).filter((b) => b.id !== branch.id);
      ok(
        await call(school, 'post', '/students').set('X-Branch-Id', main.id).send({ fullName: 'Fictional Main One' }),
        201,
      );
      ok(
        await call(school, 'post', '/students').set('X-Branch-Id', branch.id).send({ fullName: 'Fictional East One' }),
        201,
      );
      ok(
        await call(school, 'post', '/students').set('X-Branch-Id', branch.id).send({ fullName: 'Fictional East Two' }),
        201,
      );

      const all = await keys(school);
      expect(Object.fromEntries(all.branchStrength.map((b) => [b.label, b.value]))).toMatchObject({
        'East Campus': 2,
      });
      const east = await keys(school, branch.id);
      expect(east).not.toHaveProperty('branchStrength');
      expect(east.students.active).toBe(2);
      expect(east.recentAdmissions.map((s) => s.full_name).sort()).toEqual([
        'Fictional East One',
        'Fictional East Two',
      ]);
    });

    it('keeps each institute’s dashboard to its own data', async () => {
      const blocks = await keys(coaching);
      expect(blocks.students.active).toBe(0);
      expect(blocks.recentAdmissions).toEqual([]);
      expect(blocks.session).toBeNull();
    });
  });
};
