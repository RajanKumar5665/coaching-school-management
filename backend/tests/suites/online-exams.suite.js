import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne, queryRows } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { closeExpiredAttempts } from '../../src/modules/examination/online-exam.service.js';
import { runSeed } from '../../src/scripts/seed.js';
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
 * Phase 7B (online exams): the question bank, online papers built from bank copies, student sign-ins,
 * the student portal (start/resume, answers, submit), server deadlines enforced by the database, negative
 * marking, auto-submit of abandoned attempts, finalizing online papers when the exam moves to review,
 * published results for the student, and isolation between students, portals and institutes.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineOnlineExamsSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let other;
  let teacher; // evaluates exams, no bank rights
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
    withRoutedInstituteTransaction({ instituteId: client.instituteId, actor: 'test:online-exams' }, fn);
  const sql = (client, text, params) => asDb(client, () => queryOne(text, params));

  const studentLogin = async (email, portal = 'student') => {
    await setPassword(email);
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD, portal });
    expect(res.status, JSON.stringify(res.body.error)).toBe(200);
    return res.body.data.accessToken;
  };
  const asStudent = (name, method, path, instituteId = school.instituteId) => {
    const agent = request(app);
    return agent[method](`/api/v1/student${path}`)
      .set('Authorization', `Bearer ${students[name].token}`)
      .set('X-Institute-Id', instituteId);
  };
  const minutesFromNow = (m) => new Date(Date.now() + m * 60_000).toISOString();
  const examVersion = async () => ok(await call(school, 'get', `/exams/${ids.exam}`)).version;
  const paper = async () => ok(await call(school, 'get', `/exams/${ids.exam}`)).papers.find((p) => p.id === ids.paper);

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'oxa', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'oxb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.class6 = (await created(call(school, 'post', '/academics/standards').send({ name: 'Class 6' }))).id;
    ids.class7 = (await created(call(school, 'post', '/academics/standards').send({ name: 'Class 7' }))).id;
    const section = async (standardId, name) =>
      (await created(call(school, 'post', '/academics/sections').send({ standardId, name }))).id;
    ids.sixA = await section(ids.class6, 'A');
    ids.sixB = await section(ids.class6, 'B');
    ids.sevenA = await section(ids.class7, 'A');
    const subject = async (name, standardId) =>
      (await created(call(school, 'post', '/academics/subjects').send({ name, standardId }))).id;
    ids.maths = await subject('Maths', ids.class6);
    ids.science7 = await subject('Science', ids.class7);

    const addStudent = async (key, fullName, standardId, sectionId, withEmail = true) => {
      const email = `ox-${key}-${randomUUID().slice(0, 8)}@example.com`;
      const s = await created(
        call(school, 'post', '/students').send({
          fullName,
          standardId,
          sectionId,
          dateOfBirth: '2014-03-02',
          ...(withEmail ? { email } : { phone: '9876501234' }),
        }),
      );
      students[key] = { id: s.id, email: withEmail ? email : null };
    };
    await addStudent('asha', 'Asha Fictional', ids.class6, ids.sixA);
    await addStudent('bilal', 'Bilal Fictional', ids.class6, ids.sixA);
    await addStudent('chitra', 'Chitra Fictional', ids.class6, ids.sixB);
    await addStudent('dev', 'Dev Fictional', ids.class7, ids.sevenA);
    await addStudent('esha', 'Esha Fictional', ids.class6, ids.sixB, false);

    const teacherEmail = `ox-t-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(
      call(school, 'post', '/teachers').send({
        fullName: 'Fictional Teacher',
        email: teacherEmail,
        permissions: ['academic:view_assigned_classes', 'academic:evaluate_exams'],
      }),
    );
    teacher = { instituteId: school.instituteId, token: await tenantLogin(teacherEmail), id: t.id };
  });

  afterAll(disconnectDatabase);

  describe(`question bank (${mode})`, () => {
    it('stores each question type and refuses malformed ones', async () => {
      const add = (body) => call(school, 'post', '/exams/questions').send({ subjectId: ids.maths, ...body });
      const q1 = await created(
        add({
          questionType: 'SINGLE',
          text: 'What is 6 x 7?',
          options: ['42', '36', '48'],
          correct: 'A',
          marks: 4,
          negativeMarks: 1,
          explanation: 'Six sevens are forty-two.',
        }),
      );
      expect(q1).toMatchObject({ questionType: 'SINGLE', answer: { key: 'A' }, marks: 4, negativeMarks: 1 });
      expect(q1.options).toHaveLength(3);
      ids.q1 = q1.id;
      ids.q2 = (
        await created(
          add({
            questionType: 'MULTIPLE',
            text: 'Which are prime?',
            options: ['2', '4', '7', '9'],
            correct: ['C', 'A'],
            marks: 3,
          }),
        )
      ).id;
      ids.q3 = (
        await created(
          add({ questionType: 'TRUE_FALSE', text: 'Zero is even.', correct: true, marks: 2, negativeMarks: 0.5 }),
        )
      ).id;
      ids.q4 = (
        await created(
          add({
            questionType: 'NUMERIC',
            text: 'Square root of 2 (2 decimals)?',
            correct: { value: 1.41, tolerance: 0.01 },
          }),
        )
      ).id;
      ids.science = (
        await created(
          call(school, 'post', '/exams/questions').send({
            subjectId: ids.science7,
            questionType: 'TRUE_FALSE',
            text: 'Plants make food.',
            correct: true,
          }),
        )
      ).id;

      fails(await add({ questionType: 'SINGLE', text: 'Two answers', options: ['a', 'b'], correct: ['A', 'B'] }), 400);
      fails(await add({ questionType: 'SINGLE', text: 'Duplicate', options: ['x', 'X'], correct: 'A' }), 400);
      fails(
        await add({ questionType: 'TRUE_FALSE', text: 'Too harsh', correct: true, marks: 1, negativeMarks: 2 }),
        400,
        'VALIDATION_ERROR',
      );
      fails(await add({ questionType: 'NUMERIC', text: 'No answer' }), 400);
      fails(
        await call(school, 'post', '/exams/questions').send({
          subjectId: randomUUID(),
          questionType: 'TRUE_FALSE',
          text: 'Ghost subject',
          correct: true,
        }),
        400,
      );

      const list = ok(await call(school, 'get', '/exams/questions').query({ subjectId: ids.maths }));
      expect(list.map((q) => q.id).sort()).toEqual([ids.q1, ids.q2, ids.q3, ids.q4].sort());
    });

    it('keeps the bank to exam managers and other institutes out', async () => {
      fails(await call(teacher, 'get', '/exams/questions'), 403, 'FORBIDDEN');
      fails(
        await call(teacher, 'post', '/exams/questions').send({
          subjectId: ids.maths,
          questionType: 'TRUE_FALSE',
          text: 'Teacher question',
          correct: true,
        }),
        403,
        'FORBIDDEN',
      );
      fails(await call(other, 'get', `/exams/questions/${ids.q1}`), 404, 'NOT_FOUND');
      expect(ok(await call(other, 'get', '/exams/questions'))).toHaveLength(0);
    });

    it('updates with versions; new options need the answer again', async () => {
      fails(
        await call(school, 'patch', `/exams/questions/${ids.q4}`).send({ version: 9, text: 'Stale edit here' }),
        409,
        'STALE_RESOURCE',
      );
      fails(
        await call(school, 'patch', `/exams/questions/${ids.q2}`).send({ version: 1, options: ['1', '2', '3'] }),
        400,
        'VALIDATION_ERROR',
      );
      const inactive = await created(
        call(school, 'post', '/exams/questions').send({
          subjectId: ids.maths,
          questionType: 'TRUE_FALSE',
          text: 'Retired question',
          correct: false,
        }),
      );
      ids.inactive = inactive.id;
      expect(
        ok(await call(school, 'patch', `/exams/questions/${ids.inactive}`).send({ version: 1, isActive: false })),
      ).toMatchObject({ isActive: false, version: 2 });
      expect(ok(await call(school, 'get', '/exams/questions').query({ subjectId: ids.maths }))).toHaveLength(4);
      expect(
        ok(await call(school, 'get', '/exams/questions').query({ subjectId: ids.maths, includeInactive: true })),
      ).toHaveLength(5);
    });
  });

  describe(`online papers (${mode})`, () => {
    it('validates online settings and builds the paper from bank copies', async () => {
      ids.exam = (
        await created(
          call(school, 'post', '/exams').send({
            name: 'Online unit test',
            examType: 'UNIT_TEST',
            standardId: ids.class6,
            startsOn: '2026-12-01',
            endsOn: '2026-12-31',
          }),
        )
      ).id;
      const papers = `/exams/${ids.exam}/papers`;
      fails(
        await call(school, 'post', papers).send({ subjectId: ids.maths, maxMarks: 10, passMarks: 4, mode: 'ONLINE' }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'post', papers).send({
          subjectId: ids.maths,
          maxMarks: 10,
          passMarks: 4,
          durationMinutes: 30,
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'post', papers).send({
          subjectId: ids.maths,
          maxMarks: 10,
          passMarks: 4,
          mode: 'ONLINE',
          durationMinutes: 30,
          opensAt: minutesFromNow(60),
          closesAt: minutesFromNow(-60),
        }),
        400,
        'VALIDATION_ERROR',
      );
      const p = await created(
        call(school, 'post', papers).send({
          subjectId: ids.maths,
          maxMarks: 20,
          passMarks: 5,
          mode: 'ONLINE',
          durationMinutes: 30,
          opensAt: minutesFromNow(-1),
          closesAt: minutesFromNow(120),
        }),
      );
      ids.paper = p.id;
      expect(p).toMatchObject({ mode: 'ONLINE', durationMinutes: 30, shuffleQuestions: true, questionCount: 0 });

      // Opening marks entry needs questions in the online test.
      fails(
        await call(school, 'post', `/exams/${ids.exam}/status`).send({ status: 'MARKS_ENTRY', version: 1 }),
        409,
        'INVALID_STATE_TRANSITION',
      );

      const qs = `${papers}/${ids.paper}/questions`;
      fails(await call(school, 'post', qs).send({ questionIds: [ids.science] }), 400, 'VALIDATION_ERROR');
      fails(await call(school, 'post', qs).send({ questionIds: [ids.inactive] }), 400, 'VALIDATION_ERROR');
      fails(await call(teacher, 'post', qs).send({ questionIds: [ids.q1] }), 403, 'FORBIDDEN');
      const added = ok(await call(school, 'post', qs).send({ questionIds: [ids.q1, ids.q2, ids.q3, ids.q4] }));
      expect(added.added).toBe(4);
      expect(added.questions.map((q) => q.position)).toEqual([1, 2, 3, 4]);
      // Maximum follows the questions (4 + 3 + 2 + 1).
      expect(added.paper).toMatchObject({ maxMarks: 10, passMarks: 5, questionCount: 4 });
      expect(ok(await call(school, 'post', qs).send({ questionIds: [ids.q1] })).added).toBe(0);

      fails(
        await call(school, 'patch', `${papers}/${ids.paper}`).send({ version: added.paper.version, maxMarks: 50 }),
        400,
        'VALIDATION_ERROR',
      );

      // The paper keeps its copy when the bank question changes.
      ok(await call(school, 'patch', `/exams/questions/${ids.q1}`).send({ version: 1, text: 'Edited in the bank' }));
      const listed = ok(await call(school, 'get', qs));
      expect(listed.questions.find((q) => q.questionId === ids.q1).text).toBe('What is 6 x 7?');

      // Removing renumbers and lowers the maximum; pass marks above it come down too.
      const q4 = listed.questions.find((q) => q.questionId === ids.q4);
      const afterRemove = ok(await call(school, 'delete', `${qs}/${q4.id}`));
      expect(afterRemove.paper).toMatchObject({ maxMarks: 9, questionCount: 3 });
      expect(afterRemove.questions.map((q) => q.position)).toEqual([1, 2, 3]);
      const back = ok(await call(school, 'post', qs).send({ questionIds: [ids.q4] }));
      expect(back.paper.maxMarks).toBe(10);

      ok(await call(school, 'post', `/exams/${ids.exam}/status`).send({ status: 'MARKS_ENTRY', version: 1 }));
    });
  });

  describe(`student sign-in (${mode})`, () => {
    it('gives an active student with an email a STUDENT sign-in once', async () => {
      fails(await call(teacher, 'post', `/students/${students.asha.id}/sign-in`), 403, 'FORBIDDEN');
      fails(await call(school, 'post', `/students/${students.esha.id}/sign-in`), 400, 'VALIDATION_ERROR');
      for (const key of ['asha', 'bilal', 'chitra', 'dev']) {
        const granted = await created(call(school, 'post', `/students/${students[key].id}/sign-in`));
        expect(granted).toMatchObject({ studentId: students[key].id, invited: true });
        students[key].token = await studentLogin(students[key].email);
      }
      fails(await call(school, 'post', `/students/${students.asha.id}/sign-in`), 409, 'DUPLICATE_RESOURCE');
      fails(await call(other, 'post', `/students/${students.asha.id}/sign-in`), 404, 'NOT_FOUND');
      expect(ok(await call(school, 'get', `/students/${students.asha.id}`)).userId).toBeTruthy();
    });

    it('keeps students out of the staff portal and staff out of the student portal', async () => {
      // A student token (audience student) is not valid on the staff portal.
      fails(await call({ ...school, token: students.asha.token }, 'get', '/context'), 401);
      // Signing in to the staff portal with a student account gets a token, but every staff route refuses it.
      const staffToken = await studentLogin(students.asha.email, 'institute');
      fails(await call({ ...school, token: staffToken }, 'get', '/context'), 403, 'FORBIDDEN');
      fails(await call({ ...school, token: staffToken }, 'get', `/exams/${ids.exam}`), 403, 'FORBIDDEN');
      // Staff tokens are not student tokens.
      fails(
        await request(app)
          .get('/api/v1/student/exams/tests')
          .set('Authorization', `Bearer ${school.token}`)
          .set('X-Institute-Id', school.instituteId),
        401,
      );
      // A student of one institute is not a member of another.
      fails(await asStudent('asha', 'get', '/exams/tests', other.instituteId), 403);
    });
  });

  describe(`taking a test (${mode})`, () => {
    it('lists the online tests of the student’s exams only', async () => {
      const mine = ok(await asStudent('asha', 'get', '/exams/tests'));
      expect(mine.tests).toHaveLength(1);
      expect(mine.tests[0]).toMatchObject({ paperId: ids.paper, questionCount: 4, attemptId: null });
      expect(ok(await asStudent('dev', 'get', '/exams/tests')).tests).toHaveLength(0);
      fails(await asStudent('dev', 'post', `/exams/papers/${ids.paper}/attempt`), 404, 'NOT_FOUND');
    });

    it('starts and resumes one attempt without revealing answers', async () => {
      await sql(
        school,
        `UPDATE edu.exam_papers SET opens_at = now() + interval '1 hour', closes_at = now() + interval '2 hours'
          WHERE id = $1`,
        [ids.paper],
      );
      fails(await asStudent('asha', 'post', `/exams/papers/${ids.paper}/attempt`), 409, 'INVALID_STATE_TRANSITION');
      await sql(
        school,
        `UPDATE edu.exam_papers SET opens_at = now() - interval '1 minute', closes_at = now() + interval '2 hours'
          WHERE id = $1`,
        [ids.paper],
      );

      const attempt = ok(await asStudent('asha', 'post', `/exams/papers/${ids.paper}/attempt`));
      ids.ashaAttempt = attempt.id;
      expect(attempt.status).toBe('IN_PROGRESS');
      expect(attempt.questions).toHaveLength(4);
      const minutes = (new Date(attempt.deadlineAt) - new Date(attempt.startedAt)) / 60_000;
      expect(minutes).toBeCloseTo(30, 0);
      const raw = JSON.stringify(attempt);
      expect(raw).not.toContain('Six sevens');
      for (const q of attempt.questions) {
        expect(Object.keys(q).sort()).toEqual(
          ['answer', 'id', 'marks', 'negativeMarks', 'number', 'options', 'questionType', 'text'].sort(),
        );
        expect(q.answer).toBeNull();
      }
      const again = ok(await asStudent('asha', 'post', `/exams/papers/${ids.paper}/attempt`));
      expect(again.id).toBe(attempt.id);
      expect(again.questions.map((q) => q.id)).toEqual(attempt.questions.map((q) => q.id));
      fails(await asStudent('bilal', 'get', `/exams/attempts/${ids.ashaAttempt}`), 404, 'NOT_FOUND');
      ids.ashaQuestions = Object.fromEntries(
        (
          await asDb(school, () =>
            queryRows(`SELECT id, question_id FROM edu.exam_paper_questions WHERE paper_id = $1`, [ids.paper]),
          )
        ).map((r) => [r.question_id, r.id]),
      );
    });

    it('freezes the paper once a student has started', async () => {
      const qs = `/exams/${ids.exam}/papers/${ids.paper}/questions`;
      const extra = await created(
        call(school, 'post', '/exams/questions').send({
          subjectId: ids.maths,
          questionType: 'TRUE_FALSE',
          text: 'Late addition',
          correct: true,
        }),
      );
      fails(await call(school, 'post', qs).send({ questionIds: [extra.id] }), 409, 'IMMUTABLE_RECORD');
      fails(await call(school, 'delete', `${qs}/${ids.ashaQuestions[ids.q1]}`), 409, 'IMMUTABLE_RECORD');
      await expect(
        sql(school, `DELETE FROM edu.exam_paper_questions WHERE id = $1`, [ids.ashaQuestions[ids.q1]]),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_RECORD' });
      const p = await paper();
      fails(
        await call(school, 'patch', `/exams/${ids.exam}/papers/${ids.paper}`).send({
          version: p.version,
          durationMinutes: 90,
        }),
        409,
      );
      fails(await call(school, 'delete', `/exams/${ids.exam}/papers/${ids.paper}`).send({ version: p.version }), 409);
      // Marks for an online test are not typed in.
      fails(
        await call(school, 'put', `/exams/${ids.exam}/papers/${ids.paper}/marks`).send({
          sectionId: ids.sixA,
          entries: [{ studentId: students.asha.id, marks: 10 }],
        }),
        409,
        'IMMUTABLE_RECORD',
      );
    });

    it('saves checked answers and grades the submission with negative marking', async () => {
      const put = (paperQuestionId, answer) =>
        asStudent('asha', 'put', `/exams/attempts/${ids.ashaAttempt}/answers`).send({ paperQuestionId, answer });
      fails(await put(ids.ashaQuestions[ids.q1], { key: 'Z' }), 400, 'VALIDATION_ERROR');
      fails(await put(randomUUID(), { key: 'A' }), 400, 'VALIDATION_ERROR');
      fails(
        await asStudent('bilal', 'put', `/exams/attempts/${ids.ashaAttempt}/answers`).send({
          paperQuestionId: ids.ashaQuestions[ids.q1],
          answer: { key: 'A' },
        }),
        404,
      );
      ok(await put(ids.ashaQuestions[ids.q1], { key: 'A' })); // correct: +4
      ok(await put(ids.ashaQuestions[ids.q2], { keys: ['A'] })); // incomplete: wrong, no penalty
      ok(await put(ids.ashaQuestions[ids.q3], { value: false })); // wrong: -0.5
      ok(await put(ids.ashaQuestions[ids.q4], { value: '1.4' })); // within 0.01? no -> wrong, no penalty
      expect(ok(await put(ids.ashaQuestions[ids.q4], null)).answer).toBeNull(); // cleared: unanswered
      const resumed = ok(await asStudent('asha', 'get', `/exams/attempts/${ids.ashaAttempt}`));
      expect(resumed.questions.find((q) => q.id === ids.ashaQuestions[ids.q1]).answer).toEqual({ key: 'A' });

      const submitted = ok(await asStudent('asha', 'post', `/exams/attempts/${ids.ashaAttempt}/submit`));
      expect(submitted).toMatchObject({ status: 'SUBMITTED', autoSubmitted: false });
      expect(submitted).not.toHaveProperty('score');
      expect(submitted).not.toHaveProperty('questions');
      ok(await asStudent('asha', 'post', `/exams/attempts/${ids.ashaAttempt}/submit`)); // idempotent
      fails(await put(ids.ashaQuestions[ids.q1], { key: 'B' }), 409, 'IMMUTABLE_RECORD');

      const marks = await sql(
        school,
        `SELECT marks::float8 AS marks, is_absent FROM edu.exam_marks WHERE paper_id = $1 AND student_id = $2`,
        [ids.paper, students.asha.id],
      );
      expect(marks).toEqual({ marks: 3.5, is_absent: false });
      const attempts = ok(await call(school, 'get', `/exams/${ids.exam}/papers/${ids.paper}/attempts`)).attempts;
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ score: 3.5, correctCount: 1, wrongCount: 2, unanswered: 1, answered: 3 });
    });

    it('refuses answers after the deadline in the database and grades abandoned attempts', async () => {
      // Bilal starts, answers one question, and abandons the test (attempt written directly with a short deadline).
      const attempt = await sql(
        school,
        `INSERT INTO edu.exam_attempts (institute_id, exam_id, paper_id, student_id, question_order, started_at, deadline_at)
         SELECT $1, $2, $3, $4, array_agg(id ORDER BY position), now() - interval '10 minutes',
                clock_timestamp() + interval '1500 milliseconds'
           FROM edu.exam_paper_questions WHERE paper_id = $3
         RETURNING id`,
        [school.instituteId, ids.exam, ids.paper, students.bilal.id],
      );
      await sql(
        school,
        `INSERT INTO edu.exam_attempt_answers (institute_id, attempt_id, paper_question_id, answer)
         VALUES ($1, $2, $3, '{"key":"B"}')`,
        [school.instituteId, attempt.id, ids.ashaQuestions[ids.q1]],
      );
      await new Promise((resolve) => setTimeout(resolve, 1800));
      await expect(
        sql(
          school,
          `INSERT INTO edu.exam_attempt_answers (institute_id, attempt_id, paper_question_id, answer)
           VALUES ($1, $2, $3, '{"value":true}')`,
          [school.instituteId, attempt.id, ids.ashaQuestions[ids.q3]],
        ),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_RECORD' });

      const closed = await asDb(school, () => closeExpiredAttempts(school.instituteId, { enteredBy: 'system:test' }));
      expect(closed).toBe(1);
      const graded = await sql(
        school,
        `SELECT a.status, a.auto_submitted, a.score::float8 AS score, m.marks::float8 AS marks
           FROM edu.exam_attempts a
           JOIN edu.exam_marks m ON m.paper_id = a.paper_id AND m.student_id = a.student_id
          WHERE a.id = $1`,
        [attempt.id],
      );
      // One wrong answer (-1) scores -1; the paper's marks never go below 0.
      expect(graded).toEqual({ status: 'SUBMITTED', auto_submitted: true, score: -1, marks: 0 });
      await expect(
        sql(school, `UPDATE edu.exam_attempts SET score = 10 WHERE id = $1`, [attempt.id]),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_RECORD' });
    });
  });

  describe(`review and results (${mode})`, () => {
    it('waits for the window to close, then marks non-starters absent', async () => {
      fails(
        await call(school, 'post', `/exams/${ids.exam}/status`).send({
          status: 'REVIEW',
          version: await examVersion(),
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      await sql(
        school,
        `UPDATE edu.exam_papers SET opens_at = now() - interval '3 hours', closes_at = now() - interval '1 second'
          WHERE id = $1`,
        [ids.paper],
      );
      fails(await asStudent('chitra', 'post', `/exams/papers/${ids.paper}/attempt`), 409, 'INVALID_STATE_TRANSITION');
      ok(
        await call(school, 'post', `/exams/${ids.exam}/status`).send({
          status: 'REVIEW',
          version: await examVersion(),
        }),
      );
      const chitra = await sql(school, `SELECT is_absent FROM edu.exam_marks WHERE paper_id = $1 AND student_id = $2`, [
        ids.paper,
        students.chitra.id,
      ]);
      expect(chitra).toEqual({ is_absent: true });
      // Students no longer see the test once the exam is in review.
      expect(ok(await asStudent('chitra', 'get', '/exams/tests')).tests).toHaveLength(0);
    });

    it('shows the student their own published result only', async () => {
      expect(ok(await asStudent('asha', 'get', '/exams/results'))).toHaveLength(0);
      ok(await call(school, 'post', `/exams/${ids.exam}/publish`).send({ version: await examVersion() }));
      const results = ok(await asStudent('asha', 'get', '/exams/results'));
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ examId: ids.exam, totalMarks: 3.5, maxTotal: 10, outcome: 'FAIL' });
      expect(results[0].subjects[0]).toMatchObject({ marks: 3.5 });
      const chitra = ok(await asStudent('chitra', 'get', '/exams/results'));
      expect(chitra[0]).toMatchObject({ outcome: 'ABSENT' });
      expect(ok(await asStudent('dev', 'get', '/exams/results'))).toHaveLength(0);
    });
  });
};
