import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { runSeed } from '../../src/scripts/seed.js';
import { todayInIndia } from '../../src/shared/utils/date.util.js';
import { aiAnswer, aiError, startAiStub } from '../helpers/ai-stub.js';
import { makePdf, makePng } from '../helpers/files.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  setPassword,
  tenantLogin,
  TEST_PASSWORD,
} from '../helpers/institute-fixture.js';

/**
 * Phase 9 (student application): the student's own home, profile, timetable, calendar, attendance, fees
 * (receipts, online-pay ownership), homework hand-in with the deadline, certificates, the notice board
 * (who may post to whom, scheduling, archive, database guard), the notification list with its unread
 * count, and the AI question generator (staff drafts -> question bank; student practice quizzes) against a
 * local stand-in for the Claude API, with limits and isolation between students and institutes.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineStudentAppSuite = ({ mode }) => {
  let operatorToken;
  let stub;
  let school;
  let other;
  let teacher; // teaches Class 6 A, may post class notices, no exam rights
  const ids = {};
  const students = {}; // name -> { id, email, token }

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url, 'SCHOOL')
      : provisionInstitute(operatorToken, planId, label, 'SCHOOL');

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const fails = (res, status, code) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (code) expect(res.body.error.code).toBe(code);
    return res.body;
  };
  const created = async (res) => ok(await res, 201);
  const asDb = (client, fn) =>
    withRoutedInstituteTransaction({ instituteId: client.instituteId, actor: 'test:student-app' }, fn);
  const sql = (client, text, params) => asDb(client, () => queryOne(text, params));
  const sqlError = async (client, text, params) => {
    try {
      await sql(client, text, params);
    } catch (err) {
      return err;
    }
    throw new Error('expected the statement to fail');
  };

  const asStudent = (name, method, path, instituteId = school.instituteId) => {
    const agent = request(app);
    return agent[method](`/api/v1/student${path}`)
      .set('Authorization', `Bearer ${students[name].token}`)
      .set('X-Institute-Id', instituteId);
  };
  const pdfOf = async (req) => {
    const res = await req.buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    return res;
  };
  const setModule = async (moduleCode, state) => {
    const res = await asOperator(operatorToken, 'put', `/institutes/${school.instituteId}/modules`).send({
      modules: [{ moduleCode, state }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const hoursFromNow = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

  // Drafted questions as the model would return them (one of each type, plus broken ones to drop).
  const draft = (over) => ({
    questionType: 'SINGLE',
    text: 'Which gas do plants take in for photosynthesis?',
    options: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Helium'],
    correctOptions: ['B'],
    correctBoolean: null,
    numericAnswer: null,
    numericTolerance: null,
    explanation: 'Plants use carbon dioxide and water to make glucose.',
    difficulty: 'EASY',
    topic: 'Photosynthesis',
    ...over,
  });
  const chapter = {
    title: 'Chapter 1: Nutrition in Plants',
    questions: [
      draft(),
      draft({
        questionType: 'MULTIPLE',
        text: 'Which are raw materials of photosynthesis?',
        options: ['Water', 'Carbon dioxide', 'Glucose', 'Starch'],
        correctOptions: ['A', 'B'],
      }),
      draft({ text: 'Two answers for a single choice?', correctOptions: ['A', 'B'] }), // dropped: invalid
      draft({ questionType: 'NUMERIC', text: 'Not asked for', options: [], correctOptions: [], numericAnswer: 6 }), // dropped
      draft({
        text: 'Where does photosynthesis mostly happen?',
        options: ['Roots', 'Leaves', 'Stem'],
        correctOptions: ['B'],
      }),
    ],
  };
  const quiz = {
    title: 'My notes on plants',
    questions: [
      draft(),
      draft({
        questionType: 'TRUE_FALSE',
        text: 'Chlorophyll is green.',
        options: [],
        correctOptions: [],
        correctBoolean: true,
      }),
      draft({
        questionType: 'NUMERIC',
        text: 'How many molecules of carbon dioxide make one glucose?',
        options: [],
        correctOptions: [],
        numericAnswer: 6,
        numericTolerance: 0,
      }),
    ],
  };
  const uploadBank = (client, fields, file = makePdf(), fileName = 'chapter-1.pdf') => {
    let req = call(client, 'post', '/exams/ai-questions');
    for (const [k, v] of Object.entries(fields)) req = req.field(k, String(v));
    return req.attach('file', file, { filename: fileName, contentType: 'application/octet-stream' });
  };
  const uploadPractice = (name, fields = {}, file = makePdf()) => {
    let req = asStudent(name, 'post', '/practice');
    for (const [k, v] of Object.entries({ count: 3, questionTypes: 'SINGLE,TRUE_FALSE,NUMERIC', ...fields })) {
      req = req.field(k, String(v));
    }
    return req.attach('file', file, { filename: 'notes.pdf', contentType: 'application/pdf' });
  };

  beforeAll(async () => {
    stub = await startAiStub();
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'sta', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'stb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.class6 = (await created(call(school, 'post', '/academics/standards').send({ name: 'Class 6' }))).id;
    const section = async (name) =>
      (await created(call(school, 'post', '/academics/sections').send({ standardId: ids.class6, name }))).id;
    ids.sixA = await section('A');
    ids.sixB = await section('B');
    ids.science = (
      await created(call(school, 'post', '/academics/subjects').send({ name: 'Science', standardId: ids.class6 }))
    ).id;

    const addStudent = async (key, fullName, sectionId) => {
      const email = `st-${key}-${randomUUID().slice(0, 8)}@example.com`;
      const s = await created(
        call(school, 'post', '/students').send({
          fullName,
          standardId: ids.class6,
          sectionId,
          dateOfBirth: '2014-05-06',
          email,
        }),
      );
      await created(call(school, 'post', `/students/${s.id}/sign-in`));
      await setPassword(email);
      const login = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: TEST_PASSWORD, portal: 'student' });
      expect(login.status, JSON.stringify(login.body.error)).toBe(200);
      students[key] = { id: s.id, email, token: login.body.data.accessToken };
    };
    await addStudent('asha', 'Asha Fictional', ids.sixA);
    await addStudent('bilal', 'Bilal Fictional', ids.sixA);
    await addStudent('chitra', 'Chitra Fictional', ids.sixB);

    const teacherEmail = `st-t-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(
      call(school, 'post', '/teachers').send({
        fullName: 'Fictional Class Teacher',
        email: teacherEmail,
        permissions: ['academic:view_assigned_classes', 'academic:send_class_announcements'],
      }),
    );
    await created(
      call(school, 'post', `/teachers/${t.id}/allocations`).send({ subjectId: ids.science, sectionId: ids.sixA }),
    );
    teacher = { instituteId: school.instituteId, token: await tenantLogin(teacherEmail), id: t.id };
  });

  afterAll(async () => {
    await stub?.close();
    await disconnectDatabase();
  });

  describe(`home and profile (${mode})`, () => {
    it('shows the signed-in student their own record and what they can use', async () => {
      const home = ok(await asStudent('asha', 'get', '/home'));
      expect(home.student).toMatchObject({
        id: students.asha.id,
        fullName: 'Asha Fictional',
        classLabel: 'Class 6 – A',
      });
      expect(home.features).toMatchObject({ homework: true, fees: true, notices: true, active: true });
      expect(home.today).toBe(todayInIndia());
      const profile = ok(await asStudent('bilal', 'get', '/profile'));
      expect(profile).toMatchObject({ id: students.bilal.id, sectionName: 'A' });
      expect(ok(await asStudent('asha', 'get', '/timetable')).entries).toEqual([]);
      expect(ok(await asStudent('asha', 'get', '/calendar')).events).toBeInstanceOf(Array);
      fails(await asStudent('asha', 'get', '/calendar?from=2026-01-01&to=2028-01-01'), 400);
    });

    it('prints the student their own ID card', async () => {
      const res = await pdfOf(asStudent('asha', 'get', '/id-card'));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('keeps students to their own institute and staff tokens out', async () => {
      fails(await asStudent('asha', 'get', '/home', other.instituteId), 403);
      fails(
        await request(app)
          .get('/api/v1/student/home')
          .set('Authorization', `Bearer ${school.token}`)
          .set('X-Institute-Id', school.instituteId),
        401,
      );
      fails(await call({ ...school, token: students.asha.token }, 'get', '/notices'), 401);
    });
  });

  describe(`attendance and fees (${mode})`, () => {
    it('shows the month of attendance with totals', async () => {
      const today = todayInIndia();
      ok(
        await call(school, 'post', '/attendance').send({
          date: today,
          sectionId: ids.sixA,
          entries: [
            { studentId: students.asha.id, status: 'PRESENT' },
            { studentId: students.bilal.id, status: 'ABSENT' },
          ],
        }),
      );
      const mine = ok(await asStudent('asha', 'get', `/attendance?month=${today.slice(0, 7)}`));
      expect(mine.totals).toMatchObject({ present: 1, absent: 0, marked: 1, percentage: 100 });
      expect(mine.days.map((d) => d.status)).toEqual(['PRESENT']);
      const his = ok(await asStudent('bilal', 'get', '/attendance'));
      expect(his.totals).toMatchObject({ present: 0, absent: 1, percentage: 0 });
      fails(await asStudent('asha', 'get', '/attendance?month=2026-13'), 400);
    });

    it('shows own invoices, payments and receipts only', async () => {
      const invoice = await created(
        call(school, 'post', '/fees/invoices').send({
          studentId: students.asha.id,
          description: 'Term 1 tuition',
          dueDate: todayInIndia(),
          grossPaise: 500000,
        }),
      );
      ids.invoice = invoice.id;
      await created(
        call(school, 'post', `/fees/invoices/${invoice.id}/payments`).send({ amountPaise: 200000, method: 'CASH' }),
      );
      const fees = ok(await asStudent('asha', 'get', '/fees'));
      expect(fees.invoices).toHaveLength(1);
      expect(fees.invoices[0]).toMatchObject({ description: 'Term 1 tuition', balancePaise: 300000 });
      expect(fees.payments).toHaveLength(1);
      expect(fees.payments[0].studentName).toBeUndefined();
      ids.receipt = fees.payments[0].receiptId;
      expect(ids.receipt).toBeTruthy();
      expect(ok(await asStudent('asha', 'get', `/fees/receipts/${ids.receipt}`)).amountPaise).toBe(200000);

      // Another student sees none of it.
      expect(ok(await asStudent('bilal', 'get', '/fees')).invoices).toEqual([]);
      fails(await asStudent('bilal', 'get', `/fees/receipts/${ids.receipt}`), 404, 'NOT_FOUND');
      fails(await asStudent('bilal', 'post', `/fees/invoices/${ids.invoice}/pay`).send({}), 404, 'NOT_FOUND');
      fails(
        await asStudent('bilal', 'post', `/fees/orders/${randomUUID()}/verify`).send({
          razorpayOrderId: 'order_Fictional001',
          razorpayPaymentId: 'pay_Fictional001',
          razorpaySignature: 'a'.repeat(64),
        }),
        404,
        'NOT_FOUND',
      );
    });
  });

  describe(`homework (${mode})`, () => {
    it('lets the student hand in, attach a file and see the review', async () => {
      const hw = await created(
        call(school, 'post', '/homework').send({
          sectionId: ids.sixA,
          subjectId: ids.science,
          title: 'Label a leaf diagram',
          dueAt: hoursFromNow(48),
          maxMarks: 10,
        }),
      );
      ids.hw = hw.id;
      const list = ok(await asStudent('asha', 'get', '/homework'));
      expect(list.map((h) => h.id)).toContain(hw.id);
      expect(ok(await asStudent('chitra', 'get', '/homework'))).toEqual([]);
      fails(await asStudent('chitra', 'get', `/homework/${hw.id}`), 404);

      // Files only after handing in.
      fails(
        await asStudent('asha', 'post', `/homework/${hw.id}/submission/files`).attach('file', makePdf(), 'leaf.pdf'),
        409,
      );
      let mine = ok(await asStudent('asha', 'put', `/homework/${hw.id}/submission`).send({ answerText: 'My diagram' }));
      expect(mine.submission).toMatchObject({ answerText: 'My diagram', isLate: false });
      expect(mine.submission.recordedBy).toBeUndefined();
      mine = ok(
        await asStudent('asha', 'post', `/homework/${hw.id}/submission/files`).attach('file', makePdf(), 'leaf.pdf'),
        201,
      );
      expect(mine.submission.files).toHaveLength(1);
      const fileId = mine.submission.files[0].id;
      expect(ok(await asStudent('asha', 'get', `/homework/${hw.id}/files/${fileId}/download`)).url).toBeTruthy();
      // A classmate cannot download it.
      fails(await asStudent('bilal', 'get', `/homework/${hw.id}/files/${fileId}/download`), 404);
      // Changing the submission needs the version.
      fails(await asStudent('asha', 'put', `/homework/${hw.id}/submission`).send({ answerText: 'Again' }), 400);
      mine = ok(
        await asStudent('asha', 'put', `/homework/${hw.id}/submission`).send({
          answerText: 'Better diagram',
          version: mine.submission.version,
        }),
      );

      const sub = ok(await call(school, 'get', `/homework/${hw.id}/submissions/${students.asha.id}`));
      ok(
        await call(school, 'post', `/homework/${hw.id}/submissions/${students.asha.id}/review`).send({
          outcome: 'REVIEWED',
          marks: 8,
          feedback: 'Neat work',
          version: sub.version,
        }),
      );
      mine = ok(await asStudent('asha', 'get', `/homework/${hw.id}`));
      expect(mine.submission).toMatchObject({ status: 'REVIEWED', marks: 8, feedback: 'Neat work' });
      expect(mine.canSubmit).toBe(false);
      fails(
        await asStudent('asha', 'put', `/homework/${hw.id}/submission`).send({
          answerText: 'Too late',
          version: mine.submission.version,
        }),
        409,
      );
    });

    it('refuses work after the deadline unless late work is allowed', async () => {
      const hw = await created(
        call(school, 'post', '/homework').send({
          sectionId: ids.sixA,
          subjectId: ids.science,
          title: 'Short deadline',
          dueAt: hoursFromNow(1),
        }),
      );
      await sql(school, `UPDATE edu.homework SET due_at = now() - interval '1 hour' WHERE id = $1`, [hw.id]);
      fails(
        await asStudent('bilal', 'put', `/homework/${hw.id}/submission`).send({ answerText: 'Late' }),
        409,
        'DEADLINE_PASSED',
      );
      expect(ok(await asStudent('bilal', 'get', `/homework/${hw.id}`)).canSubmit).toBe(false);
    });
  });

  describe(`certificates (${mode})`, () => {
    it('shows the student only their issued certificates', async () => {
      let doc = await created(
        call(school, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: students.asha.id,
          details: { purpose: 'Bank account opening' },
        }),
      );
      expect(ok(await asStudent('asha', 'get', '/documents'))).toEqual([]); // drafts stay with staff
      fails(await pdfOf(asStudent('asha', 'get', `/documents/${doc.id}/pdf`)), 404);
      doc = ok(await call(school, 'post', `/documents/${doc.id}/submit`).send({ version: doc.version }));
      doc = ok(await call(school, 'post', `/documents/${doc.id}/approve`).send({ version: doc.version }));
      expect(doc.status).toBe('ISSUED');
      ids.certificate = doc.id;

      const list = ok(await asStudent('asha', 'get', '/documents'));
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: doc.id, status: 'ISSUED', documentNumber: doc.documentNumber });
      const pdf = await pdfOf(asStudent('asha', 'get', `/documents/${doc.id}/pdf`));
      expect(pdf.status).toBe(200);
      expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
      expect(ok(await asStudent('bilal', 'get', '/documents'))).toEqual([]);
      expect((await pdfOf(asStudent('bilal', 'get', `/documents/${doc.id}/pdf`))).status).toBe(404);
    });
  });

  describe(`notice board (${mode})`, () => {
    it('lets managers post to anyone and class teachers only to their own classes', async () => {
      const all = await created(
        call(school, 'post', '/notices').send({
          audience: 'ALL',
          title: 'School closed on Friday',
          body: 'For the local festival.',
          pinned: true,
        }),
      );
      expect(all).toMatchObject({ audience: 'ALL', branchId: null, pinned: true, status: 'PUBLISHED' });
      ids.noticeAll = all.id;
      ids.noticeSixB = (
        await created(
          call(school, 'post', '/notices').send({
            audience: 'SECTION',
            targetId: ids.sixB,
            title: 'Class 6 B picnic',
            body: 'Bring a water bottle.',
          }),
        )
      ).id;
      const mine = await created(
        call(teacher, 'post', '/notices').send({
          audience: 'SECTION',
          targetId: ids.sixA,
          title: 'Science test on Monday',
          body: 'Chapter 1 only.',
        }),
      );
      ids.noticeSixA = mine.id;
      ids.noticeSixAVersion = mine.version;

      fails(
        await call(teacher, 'post', '/notices').send({
          audience: 'SECTION',
          targetId: ids.sixB,
          title: 'Nope',
          body: 'x',
        }),
        403,
        'OUT_OF_SCOPE',
      );
      fails(await call(teacher, 'post', '/notices').send({ audience: 'ALL', title: 'Nope', body: 'x' }), 403);
      fails(await call(school, 'post', '/notices').send({ audience: 'SECTION', title: 'No target', body: 'x' }), 400);
      fails(
        await call(school, 'post', '/notices').send({
          audience: 'SECTION',
          targetId: randomUUID(),
          title: 'Ghost class',
          body: 'x',
        }),
        400,
      );
      fails(
        await call(other, 'post', '/notices').send({
          audience: 'SECTION',
          targetId: ids.sixA,
          title: 'Other institute',
          body: 'x',
        }),
        400,
      );
      // A teacher edits only their own notices.
      fails(
        await call(teacher, 'patch', `/notices/${ids.noticeAll}`).send({ version: all.version, title: 'Changed' }),
        403,
      );
      // Scheduled notices stay hidden until their time.
      ids.noticeLater = (
        await created(
          call(school, 'post', '/notices').send({
            audience: 'ALL',
            title: 'Exam timetable',
            body: 'Coming next week.',
            publishAt: hoursFromNow(24),
          }),
        )
      ).id;
      fails(
        await call(school, 'post', '/notices').send({
          audience: 'ALL',
          title: 'Too far ahead',
          body: 'x',
          publishAt: hoursFromNow(24 * 90),
        }),
        400,
      );
      const listed = ok(await call(school, 'get', '/notices'));
      expect(listed.map((n) => n.id)).toEqual(expect.arrayContaining([ids.noticeAll, ids.noticeSixA]));
    });

    it('shows each student the notices addressed to them', async () => {
      const titlesFor = async (name) => ok(await asStudent(name, 'get', '/notices')).map((n) => n.title);
      expect(await titlesFor('asha')).toEqual(['School closed on Friday', 'Science test on Monday']);
      expect(await titlesFor('chitra')).toEqual(['School closed on Friday', 'Class 6 B picnic']);
      const notice = ok(await asStudent('asha', 'get', '/notices'))[0];
      expect(notice.createdByMemberId).toBeUndefined();

      const edited = ok(
        await call(teacher, 'patch', `/notices/${ids.noticeSixA}`).send({
          version: ids.noticeSixAVersion,
          body: 'Chapters 1 and 2.',
        }),
      );
      fails(
        await call(teacher, 'patch', `/notices/${ids.noticeSixA}`).send({
          version: ids.noticeSixAVersion,
          body: 'Stale',
        }),
        409,
      );
      ok(await call(teacher, 'post', `/notices/${ids.noticeSixA}/archive`).send({ version: edited.version }));
      expect(await titlesFor('asha')).toEqual(['School closed on Friday']);
    });

    it('the database keeps the audience fixed and archived notices frozen', async () => {
      const moved = await sqlError(school, `UPDATE edu.notices SET section_id = $2 WHERE id = $1`, [
        ids.noticeSixB,
        ids.sixA,
      ]);
      expect(moved.code).toBe('IMMUTABLE_RECORD');
      const archived = await sqlError(school, `UPDATE edu.notices SET title = 'Revived' WHERE id = $1`, [
        ids.noticeSixA,
      ]);
      expect(archived.code).toBe('IMMUTABLE_RECORD');
    });
  });

  describe(`notifications (${mode})`, () => {
    it('lists notices and events from the student’s own records with an unread count', async () => {
      const feed = ok(await asStudent('asha', 'get', '/notifications'));
      const kinds = new Set(feed.items.map((i) => i.kind));
      for (const kind of [
        'NOTICE',
        'HOMEWORK_ASSIGNED',
        'HOMEWORK_REVIEWED',
        'FEE_INVOICE',
        'FEE_PAID',
        'CERTIFICATE_ISSUED',
      ]) {
        expect(kinds, kind).toContain(kind);
      }
      expect(feed.unread).toBe(feed.items.length);
      expect(feed.items.find((i) => i.kind === 'CERTIFICATE_ISSUED').title).toContain('Bonafide');

      // Chitra (other section, no fees, no certificate) gets none of Asha's events.
      const theirs = ok(await asStudent('chitra', 'get', '/notifications'));
      expect(theirs.items.every((i) => i.kind === 'NOTICE')).toBe(true);

      ok(await asStudent('asha', 'post', '/notifications/seen'));
      const after = ok(await asStudent('asha', 'get', '/notifications'));
      expect(after.unread).toBe(0);
      expect(ok(await asStudent('asha', 'get', '/home')).unread).toBe(0);
      expect(ok(await asStudent('chitra', 'get', '/home')).unread).toBeGreaterThan(0);
    });
  });

  describe(`AI question generator (${mode})`, () => {
    it('is off until the operator enables it', async () => {
      fails(await uploadPractice('asha'), 403, 'MODULE_DISABLED');
      fails(await uploadBank(school, { subjectId: ids.science }), 403, 'MODULE_DISABLED');
      await setModule('ai_questions', 'ENABLED');
      expect(ok(await asStudent('asha', 'get', '/home')).features.aiPractice).toBe(true);
    });

    it('drafts questions from a chapter PDF and saves chosen ones to the bank', async () => {
      fails(await call(teacher, 'get', '/exams/ai-questions'), 403);
      fails(await uploadBank(school, { subjectId: ids.science }, makePng(), 'photo.png'), 415, 'UNSUPPORTED_FILE_TYPE');
      fails(await uploadBank(school, { subjectId: randomUUID() }), 400);

      stub.queue.push(aiAnswer(chapter));
      const before = stub.requests.length;
      const set = ok(
        await uploadBank(school, {
          subjectId: ids.science,
          count: 5,
          questionTypes: 'SINGLE,MULTIPLE',
          focus: 'leaves',
        }),
        201,
      );
      expect(stub.requests).toHaveLength(before + 1);
      const sent = stub.requests.at(-1);
      expect(sent.path).toBe('/v1/messages');
      expect(sent.headers['x-api-key']).toBe('test-key-not-real');
      expect(sent.headers['anthropic-version']).toBeTruthy();
      expect(sent.body.model).toBe(env.ANTHROPIC_MODEL);
      expect(sent.body.output_config.format.type).toBe('json_schema');
      const [doc, text] = sent.body.messages[0].content;
      expect(doc).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf' } });
      expect(Buffer.from(doc.source.data, 'base64').equals(makePdf())).toBe(true);
      expect(text.text).toContain('<focus>leaves</focus>');

      expect(set).toMatchObject({ status: 'SUCCEEDED', title: 'Chapter 1: Nutrition in Plants', inputTokens: 1200 });
      expect(set.questions.map((q) => q.questionType)).toEqual(['SINGLE', 'MULTIPLE', 'SINGLE']); // broken ones dropped
      expect(set.questions[0]).toMatchObject({ index: 0, correct: 'B', saved: false });
      ids.bankSet = set.id;

      const saved = ok(
        await call(school, 'post', `/exams/ai-questions/${set.id}/save`).send({ indexes: [2, 0], marks: 2 }),
        201,
      );
      expect(saved.questionIds).toHaveLength(2);
      expect(saved.questions.filter((q) => q.saved).map((q) => q.index)).toEqual([0, 2]);
      const bank = ok(await call(school, 'get', '/exams/questions').query({ subjectId: ids.science }));
      expect(bank.map((q) => q.text)).toEqual(
        expect.arrayContaining([
          'Which gas do plants take in for photosynthesis?',
          'Where does photosynthesis mostly happen?',
        ]),
      );
      fails(await call(school, 'post', `/exams/ai-questions/${set.id}/save`).send({ indexes: [0] }), 409);
      fails(await call(school, 'post', `/exams/ai-questions/${set.id}/save`).send({ indexes: [9] }), 400);
      fails(await call(other, 'get', `/exams/ai-questions/${set.id}`), 403); // module off there
      expect(ok(await call(school, 'get', '/exams/ai-questions'))[0].id).toBe(set.id);
    });

    it('records refusals and reports provider errors without storing them', async () => {
      stub.queue.push(aiAnswer('', { stopReason: 'refusal', outputTokens: 5 }));
      fails(await uploadBank(school, { subjectId: ids.science }), 422, 'AI_REFUSED');
      stub.queue.push(aiError(400));
      fails(await uploadBank(school, { subjectId: ids.science }), 422, 'AI_DOCUMENT_REJECTED');
      stub.queue.push(aiError(529, 'overloaded_error'));
      fails(await uploadBank(school, { subjectId: ids.science }), 503, 'AI_UNAVAILABLE');
      stub.queue.push(aiAnswer({ title: 'Blank', questions: [] }));
      fails(await uploadBank(school, { subjectId: ids.science }), 422, 'AI_NO_QUESTIONS');

      const list = ok(await call(school, 'get', '/exams/ai-questions'));
      expect(list.map((g) => g.status)).toEqual(['FAILED', 'FAILED', 'SUCCEEDED']);
      expect(list[1]).toMatchObject({ errorCode: 'AI_REFUSED', questionCount: 0 });
      expect(ok(await call(school, 'get', `/exams/ai-questions/${list[1].id}`))).toMatchObject({
        outputTokens: 5,
        questions: [],
      });
      // Monthly limit (4 in tests): three stored; one more, then refused without calling the provider.
      stub.queue.push(aiAnswer(chapter));
      ok(await uploadBank(school, { subjectId: ids.science }), 201);
      const calls = stub.requests.length;
      fails(await uploadBank(school, { subjectId: ids.science }), 429, 'AI_LIMIT_REACHED');
      expect(stub.requests).toHaveLength(calls);
    });

    it('gives students a practice quiz from their notes, graded once', async () => {
      stub.queue.push(aiAnswer(quiz));
      const made = ok(await uploadPractice('asha'), 201);
      expect(made.questions).toHaveLength(3);
      expect(made.questions[0].correctAnswer).toBeUndefined();
      expect(made.questions[0].options.map((o) => o.key)).toEqual(['A', 'B', 'C', 'D']);
      ids.quiz = made.id;
      fails(await asStudent('bilal', 'get', `/practice/${made.id}`), 404);
      fails(await asStudent('bilal', 'post', `/practice/${made.id}/submit`).send({ answers: [] }), 404);
      fails(
        await asStudent('asha', 'post', `/practice/${made.id}/submit`).send({ answers: [{ index: 7, answer: null }] }),
        400,
      );

      const graded = ok(
        await asStudent('asha', 'post', `/practice/${made.id}/submit`).send({
          answers: [
            { index: 0, answer: { key: 'B' } },
            { index: 1, answer: { value: true } },
            { index: 2, answer: { value: 5 } },
          ],
        }),
      );
      expect(graded).toMatchObject({ score: 2, maxScore: 3 });
      expect(graded.questions.map((q) => q.verdict)).toEqual(['CORRECT', 'CORRECT', 'WRONG']);
      expect(graded.questions[2]).toMatchObject({ correctAnswer: { value: 6 }, yourAnswer: { value: 5 } });
      fails(await asStudent('asha', 'post', `/practice/${made.id}/submit`).send({ answers: [] }), 409);

      // Practice never reaches the question bank, and its questions cannot be changed afterwards.
      const frozen = await sqlError(school, `UPDATE edu.ai_question_generations SET score = 3 WHERE id = $1`, [
        made.id,
      ]);
      expect(frozen.code).toBe('IMMUTABLE_RECORD');
      const removed = await sqlError(school, `DELETE FROM edu.ai_question_generations WHERE id = $1`, [made.id]);
      expect(['FORBIDDEN', 'IMMUTABLE_RECORD']).toContain(removed.code);
    });

    it('limits practice quizzes per student per day', async () => {
      stub.queue.push(aiAnswer(quiz), aiAnswer(quiz));
      ok(await uploadPractice('asha'), 201);
      ok(await uploadPractice('asha'), 201);
      const calls = stub.requests.length;
      fails(await uploadPractice('asha'), 429, 'AI_LIMIT_REACHED');
      expect(stub.requests).toHaveLength(calls);
      const list = ok(await asStudent('asha', 'get', '/practice'));
      expect(list.usage).toEqual({ used: 3, limit: 3 });
      expect(list.items).toHaveLength(3);
      // Another student has their own allowance and sees none of Asha's quizzes.
      const theirs = ok(await asStudent('bilal', 'get', '/practice'));
      expect(theirs).toMatchObject({ items: [], usage: { used: 0, limit: 3 } });
    });
  });
};
