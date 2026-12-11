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
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 7A (examinations): grading scales, exam setup with papers, the DRAFT -> MARKS_ENTRY -> REVIEW ->
 * PUBLISHED flow, teacher-scoped marks entry with versions, database locks on marks and published results,
 * computed results (totals, grades, pass/fail, rank), publication rounds and withdrawal, the signed-out
 * result check and marksheet verification, coaching batch targets, and institute isolation.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineExaminationsSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let coaching;
  let maths; // teaches Maths in 6A
  let classTeacher; // class teacher of 6B
  let accountant; // no exam rights
  let schoolCode;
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
  const created = async (res) => ok(await res, 201);
  const addTeacher = async (client, name) => {
    const email = `ex-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(
      call(client, 'post', '/teachers').send({
        fullName: name,
        email,
        permissions: ['academic:view_assigned_classes', 'academic:evaluate_exams'],
      }),
    );
    return { instituteId: client.instituteId, token: await tenantLogin(email), id: t.id };
  };
  const exam = async (client, id) => ok(await call(client, 'get', `/exams/${id}`));
  const sheet = (client, paperId, group) =>
    call(client, 'get', `/exams/${ids.term}/papers/${paperId}/marks`).query(group);
  const save = (client, paperId, group, entries) =>
    call(client, 'put', `/exams/${ids.term}/papers/${paperId}/marks`).send({ ...group, entries });
  const asDb = (client, sql, params) =>
    withRoutedInstituteTransaction({ instituteId: client.instituteId, actor: 'test:exam-lock' }, () =>
      queryOne(sql, params),
    );
  const publicApi = () => request(app);

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'exa', env.DEDICATED_MIGRATION_DATABASE_URL, 'SCHOOL');
    coaching = await provision(plans.GROWTH.id, 'exb', env.DEDICATED_MIGRATION_DATABASE_URL_2, 'COACHING');
    schoolCode = ok(await call(school, 'get', '/context')).instituteCode;

    ids.class6 = (
      await created(call(school, 'post', '/academics/standards').send({ name: 'Class 6', displayOrder: 6 }))
    ).id;
    ids.class7 = (
      await created(call(school, 'post', '/academics/standards').send({ name: 'Class 7', displayOrder: 7 }))
    ).id;
    const section = async (name) =>
      (await created(call(school, 'post', '/academics/sections').send({ standardId: ids.class6, name }))).id;
    ids.sixA = await section('A');
    ids.sixB = await section('B');
    const subject = async (name, standardId) =>
      (await created(call(school, 'post', '/academics/subjects').send({ name, ...(standardId && { standardId }) }))).id;
    ids.maths = await subject('Maths', ids.class6);
    ids.english = await subject('English');
    ids.science7 = await subject('Science', ids.class7);
    const student = async (fullName, sectionId, rollNumber) =>
      created(
        call(school, 'post', '/students').send({
          fullName,
          standardId: ids.class6,
          sectionId,
          rollNumber,
          dateOfBirth: '2014-05-17',
        }),
      );
    const a1 = await student('Asha Fictional', ids.sixA, '1');
    ids.a1 = a1.id;
    ids.a1Code = a1.studentCode;
    ids.a2 = (await student('Bilal Fictional', ids.sixA, '2')).id;
    ids.a3 = (await student('Chitra Fictional', ids.sixA, '3')).id;
    ids.b1 = (await student('Dev Fictional', ids.sixB, '1')).id;

    maths = await addTeacher(school, 'Fictional Maths Teacher');
    classTeacher = await addTeacher(school, 'Fictional Class Teacher');
    await created(
      call(school, 'post', `/teachers/${maths.id}/allocations`).send({ subjectId: ids.maths, sectionId: ids.sixA }),
    );
    ok(
      await call(school, 'patch', `/academics/sections/${ids.sixB}`).send({
        version: 1,
        classTeacherId: classTeacher.id,
      }),
    );
    const accountantEmail = `ex-acc-${randomUUID().slice(0, 8)}@example.com`;
    await created(
      call(school, 'post', '/users').send({
        fullName: 'Fictional Accountant',
        email: accountantEmail,
        roleCode: 'ACCOUNTANT',
        allBranches: true,
      }),
    );
    accountant = { instituteId: school.instituteId, token: await tenantLogin(accountantEmail) };
  });

  afterAll(disconnectDatabase);

  describe(`grading scales (${mode})`, () => {
    it('validates bands and makes the first scale the default', async () => {
      const bands = [
        { grade: 'A', minPercent: 80, gradePoint: 10 },
        { grade: 'B', minPercent: 60, gradePoint: 8 },
        { grade: 'C', minPercent: 33 },
        { grade: 'D', minPercent: 0, remark: 'Needs improvement' },
      ];
      fails(
        await call(school, 'post', '/exams/grading-scales').send({ name: 'No floor', bands: bands.slice(0, 3) }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'post', '/exams/grading-scales').send({
          name: 'Twice',
          bands: [...bands, { grade: 'a', minPercent: 90 }],
        }),
        400,
        'VALIDATION_ERROR',
      );
      const scale = await created(call(school, 'post', '/exams/grading-scales').send({ name: 'Standard', bands }));
      ids.scale = scale.id;
      expect(scale).toMatchObject({ isDefault: true, version: 1 });
      expect(scale.bands.map((b) => b.grade)).toEqual(['A', 'B', 'C', 'D']);

      fails(await call(accountant, 'post', '/exams/grading-scales').send({ name: 'X', bands }), 403, 'FORBIDDEN');
      fails(await call(accountant, 'get', '/exams/grading-scales'), 403, 'FORBIDDEN');
      expect(ok(await call(maths, 'get', '/exams/grading-scales'))).toHaveLength(1);
      fails(
        await call(maths, 'post', '/exams/grading-scales').send({ name: 'Teacher scale', bands }),
        403,
        'FORBIDDEN',
      );
    });
  });

  describe(`exam setup (${mode})`, () => {
    it('creates an exam for a class with checked input and the default grading scale', async () => {
      fails(
        await call(school, 'post', '/exams').send({
          name: 'Bad',
          standardId: ids.class6,
          courseId: randomUUID(),
          startsOn: '2026-09-01',
          endsOn: '2026-09-10',
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'post', '/exams').send({
          name: 'Backwards',
          standardId: ids.class6,
          startsOn: '2026-09-10',
          endsOn: '2026-09-01',
        }),
        400,
        'VALIDATION_ERROR',
      );
      const term = await created(
        call(school, 'post', '/exams').send({
          name: 'Term 1',
          examType: 'TERM',
          standardId: ids.class6,
          startsOn: '2026-09-01',
          endsOn: '2026-09-10',
        }),
      );
      ids.term = term.id;
      expect(term).toMatchObject({
        status: 'DRAFT',
        targetName: 'Class 6',
        gradingScaleId: ids.scale,
        studentCount: 4,
        papers: [],
      });
      fails(
        await call(maths, 'post', '/exams').send({
          name: 'T',
          standardId: ids.class6,
          startsOn: '2026-09-01',
          endsOn: '2026-09-01',
        }),
        403,
        'FORBIDDEN',
      );
    });

    it('adds papers only for subjects of the class, with pass marks within the maximum', async () => {
      fails(
        await call(school, 'post', `/exams/${ids.term}/papers`).send({
          subjectId: ids.science7,
          maxMarks: 100,
          passMarks: 33,
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(school, 'post', `/exams/${ids.term}/papers`).send({
          subjectId: ids.maths,
          maxMarks: 50,
          passMarks: 60,
        }),
        400,
        'VALIDATION_ERROR',
      );
      ids.mathsPaper = (
        await created(
          call(school, 'post', `/exams/${ids.term}/papers`).send({
            subjectId: ids.maths,
            examDate: '2026-09-02',
            maxMarks: 100,
            passMarks: 33,
            displayOrder: 1,
          }),
        )
      ).id;
      ids.englishPaper = (
        await created(
          call(school, 'post', `/exams/${ids.term}/papers`).send({
            subjectId: ids.english,
            maxMarks: 50,
            passMarks: 17,
            displayOrder: 2,
          }),
        )
      ).id;
      fails(
        await call(school, 'post', `/exams/${ids.term}/papers`).send({
          subjectId: ids.maths,
          maxMarks: 100,
          passMarks: 33,
        }),
        409,
        'DUPLICATE_RESOURCE',
      );
      expect((await exam(school, ids.term)).papers.map((p) => p.subjectName)).toEqual(['Maths', 'English']);
    });

    it('hides draft exams from teachers and needs a paper before marks entry opens', async () => {
      expect(ok(await call(maths, 'get', '/exams'))).toEqual([]);
      fails(await call(maths, 'get', `/exams/${ids.term}`), 404, 'NOT_FOUND');

      const empty = await created(
        call(school, 'post', '/exams').send({
          name: 'Unit test',
          examType: 'UNIT_TEST',
          standardId: ids.class6,
          startsOn: '2026-08-01',
          endsOn: '2026-08-01',
        }),
      );
      fails(
        await call(school, 'post', `/exams/${empty.id}/status`).send({ status: 'MARKS_ENTRY', version: 1 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(await call(school, 'post', `/exams/${empty.id}/status`).send({ status: 'REVIEW', version: 1 }), 409);
      ok(await call(school, 'delete', `/exams/${empty.id}`).send({ version: 1 }));
      fails(await call(school, 'get', `/exams/${empty.id}`), 404, 'NOT_FOUND');

      // Marks cannot be saved while the exam is a draft.
      fails(
        await save(school, ids.mathsPaper, { sectionId: ids.sixA }, [{ studentId: ids.a1, marks: 50 }]),
        409,
        'IMMUTABLE_RECORD',
      );
      const term = await exam(school, ids.term);
      const opened = ok(
        await call(school, 'post', `/exams/${ids.term}/status`).send({ status: 'MARKS_ENTRY', version: term.version }),
      );
      expect(opened.status).toBe('MARKS_ENTRY');
      fails(await call(school, 'delete', `/exams/${ids.term}`).send({ version: opened.version }), 409);
    });
  });

  describe(`marks entry (${mode})`, () => {
    it('gives each teacher only the sheets they teach', async () => {
      const all = ok(await call(school, 'get', `/exams/${ids.term}/sheets`));
      expect(all).toHaveLength(4);
      const own = ok(await call(maths, 'get', `/exams/${ids.term}/sheets`));
      expect(own.map((s) => [s.subjectName, s.groupName])).toEqual([['Maths', 'Class 6 – A']]);
      expect(own[0]).toMatchObject({ studentCount: 3, enteredCount: 0 });
      const ct = ok(await call(classTeacher, 'get', `/exams/${ids.term}/sheets`));
      expect(ct.map((s) => s.subjectName).sort()).toEqual(['English', 'Maths']);
      expect(ok(await call(maths, 'get', '/exams')).map((e) => e.id)).toEqual([ids.term]);
      fails(await call(accountant, 'get', '/exams'), 403, 'FORBIDDEN');
    });

    it('saves marks with checks on range, roster, scope and versions', async () => {
      const sixA = { sectionId: ids.sixA };
      const roster = ok(await sheet(maths, ids.mathsPaper, sixA));
      expect(roster.students.map((s) => s.rollNumber)).toEqual(['1', '2', '3']);

      fails(await save(maths, ids.mathsPaper, sixA, [{ studentId: ids.a1, marks: 101 }]), 400, 'VALIDATION_ERROR');
      fails(await save(maths, ids.mathsPaper, sixA, [{ studentId: ids.a1 }]), 400, 'VALIDATION_ERROR');
      fails(await save(maths, ids.mathsPaper, sixA, [{ studentId: ids.b1, marks: 10 }]), 400, 'VALIDATION_ERROR');
      fails(
        await save(maths, ids.mathsPaper, { sectionId: ids.sixB }, [{ studentId: ids.b1, marks: 10 }]),
        403,
        'OUT_OF_SCOPE',
      );
      fails(await save(maths, ids.englishPaper, sixA, [{ studentId: ids.a1, marks: 10 }]), 403, 'OUT_OF_SCOPE');
      fails(await sheet(maths, ids.englishPaper, sixA), 403, 'OUT_OF_SCOPE');
      fails(await save(accountant, ids.mathsPaper, sixA, [{ studentId: ids.a1, marks: 10 }]), 403, 'FORBIDDEN');

      const saved = ok(
        await save(maths, ids.mathsPaper, sixA, [
          { studentId: ids.a1, marks: 95 },
          { studentId: ids.a2, isAbsent: true, marks: 12 },
          { studentId: ids.a3, marks: 40, remarks: 'Rechecked' },
        ]),
      );
      expect(saved.saved).toBe(3);
      const row = (id) => saved.students.find((s) => s.studentId === id);
      expect(row(ids.a2)).toMatchObject({ isAbsent: true, marks: null, version: 1 });
      expect(row(ids.a3)).toMatchObject({ marks: 40, remarks: 'Rechecked', version: 1 });

      // A row saved without the version the client saw (already exists) is refused as stale.
      fails(await save(maths, ids.mathsPaper, sixA, [{ studentId: ids.a3, marks: 41 }]), 409, 'STALE_RESOURCE');
      ok(await save(maths, ids.mathsPaper, sixA, [{ studentId: ids.a3, marks: 45, version: 1 }]));
      fails(
        await save(maths, ids.mathsPaper, sixA, [
          { studentId: ids.a1, marks: 96, version: 1 },
          { studentId: ids.a3, marks: 46, version: 1 },
        ]),
        409,
        'STALE_RESOURCE',
      );
      // The whole save rolled back: a1 kept 95.
      const after = ok(await sheet(school, ids.mathsPaper, sixA)).students;
      expect(after.find((s) => s.studentId === ids.a1)).toMatchObject({ marks: 95, version: 1 });
      expect(after.find((s) => s.studentId === ids.a3)).toMatchObject({ marks: 45, version: 2 });
    });

    it('refuses review while marks are missing, then accepts once every sheet is complete', async () => {
      const term = await exam(school, ids.term);
      const refused = fails(
        await call(school, 'post', `/exams/${ids.term}/status`).send({ status: 'REVIEW', version: term.version }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      expect(refused.error.details.missing.map((m) => [m.subjectName, m.missing]).sort()).toEqual([
        ['English', 4],
        ['Maths', 1],
      ]);

      ok(
        await save(school, ids.englishPaper, { sectionId: ids.sixA }, [
          { studentId: ids.a1, marks: 45 },
          { studentId: ids.a2, marks: 30 },
          { studentId: ids.a3, marks: 20 },
        ]),
      );
      // The class teacher of 6B enters both subjects for 6B.
      ok(await save(classTeacher, ids.mathsPaper, { sectionId: ids.sixB }, [{ studentId: ids.b1, marks: 30 }]));
      ok(await save(classTeacher, ids.englishPaper, { sectionId: ids.sixB }, [{ studentId: ids.b1, marks: 49.5 }]));
      fails(
        await save(classTeacher, ids.mathsPaper, { sectionId: ids.sixA }, [
          { studentId: ids.a1, marks: 1, version: 1 },
        ]),
        403,
        'OUT_OF_SCOPE',
      );

      const review = ok(
        await call(school, 'post', `/exams/${ids.term}/status`).send({ status: 'REVIEW', version: term.version }),
      );
      expect(review.status).toBe('REVIEW');
      expect(review.marksEntered).toBe(8);
    });

    it('locks marks and papers outside marks entry, in the service and in the database', async () => {
      fails(
        await save(school, ids.mathsPaper, { sectionId: ids.sixA }, [{ studentId: ids.a1, marks: 99, version: 1 }]),
        409,
        'IMMUTABLE_RECORD',
      );
      fails(
        await call(school, 'post', `/exams/${ids.term}/papers`).send({
          subjectId: ids.english,
          maxMarks: 10,
          passMarks: 1,
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      await expect(
        asDb(school, `UPDATE edu.exam_marks SET marks = 99 WHERE paper_id = $1 AND student_id = $2 RETURNING id`, [
          ids.mathsPaper,
          ids.a1,
        ]),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_RECORD' });
    });
  });

  describe(`results and publication (${mode})`, () => {
    it('computes totals, grades, pass or fail and rank from the marks', async () => {
      const data = ok(await call(school, 'get', `/exams/${ids.term}/results`));
      expect(data.provisional).toBe(true);
      const byId = Object.fromEntries(data.results.map((r) => [r.studentId, r]));
      // Asha: 95 + 45 = 140 / 150 = 93.33% -> A, rank 1.
      expect(byId[ids.a1]).toMatchObject({
        totalMarks: 140,
        maxTotal: 150,
        percentage: 93.33,
        grade: 'A',
        outcome: 'PASS',
        rank: 1,
      });
      // Dev: 30 + 49.5 = 79.5 -> 53% -> C; failed Maths (30 < 33).
      expect(byId[ids.b1]).toMatchObject({ totalMarks: 79.5, percentage: 53, grade: 'C', outcome: 'FAIL', rank: 2 });
      // Chitra: 45 + 20 = 65 -> 43.33% -> C, passed both.
      expect(byId[ids.a3]).toMatchObject({ totalMarks: 65, outcome: 'PASS', grade: 'C', rank: 3 });
      // Bilal: absent in Maths -> FAIL (not ABSENT, he sat English).
      expect(byId[ids.a2]).toMatchObject({ totalMarks: 30, outcome: 'FAIL', rank: 4 });
      expect(byId[ids.a2].subjects[0]).toMatchObject({ subject: 'Maths', absent: true, passed: false, marks: null });
      expect(byId[ids.a1].subjects[1]).toMatchObject({ subject: 'English', marks: 45, grade: 'A' });
      expect(data.summary).toMatchObject({ students: 4, passed: 2, failed: 2, absent: 0 });
      expect(data.papers.find((p) => p.subjectName === 'Maths')).toMatchObject({
        entered: 4,
        absent: 1,
        highest: 95,
        passed: 2,
      });

      fails(await call(maths, 'get', `/exams/${ids.term}/results`), 403, 'FORBIDDEN');
      fails(await call(school, 'get', `/exams/${ids.term}/results/${ids.a1}`), 409);
    });

    it('publishes a frozen round with verification codes; published results never change', async () => {
      const term = await exam(school, ids.term);
      fails(
        await call(school, 'post', `/exams/${ids.term}/publish`).send({ version: term.version - 1 }),
        409,
        'STALE_RESOURCE',
      );
      const published = ok(await call(school, 'post', `/exams/${ids.term}/publish`).send({ version: term.version }));
      expect(published).toMatchObject({ status: 'PUBLISHED', publicationRound: 1 });
      expect(published.publishedAt).toBeTruthy();

      const data = ok(await call(school, 'get', `/exams/${ids.term}/results`));
      expect(data.provisional).toBe(false);
      expect(data.results).toHaveLength(4);
      expect(data.results.every((r) => /^[A-Z2-9]{12}$/.test(r.verificationCode) && r.round === 1)).toBe(true);
      const mine = ok(await call(school, 'get', `/exams/${ids.term}/results/${ids.a1}`));
      expect(mine.result).toMatchObject({ percentage: 93.33, grade: 'A', rank: 1 });
      ids.code1 = mine.result.verificationCode;

      await expect(
        asDb(school, `UPDATE edu.exam_results SET total_marks = 150 WHERE student_id = $1 RETURNING id`, [ids.a1]),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_RECORD' });
      // The app role holds no DELETE grant on results at all.
      await expect(
        asDb(school, `DELETE FROM edu.exam_results WHERE student_id = $1 RETURNING id`, [ids.a1]),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      fails(
        await call(school, 'post', `/exams/${ids.term}/status`).send({
          status: 'MARKS_ENTRY',
          version: published.version,
        }),
        409,
      );
    });

    it('answers the signed-out result check only with the right student code and date of birth', async () => {
      const lookup = (body) => publicApi().post('/api/v1/public/results/lookup').send(body);
      const found = ok(await lookup({ instituteCode: schoolCode, studentCode: ids.a1Code, dateOfBirth: '2014-05-17' }));
      expect(found.results).toHaveLength(1);
      expect(found.results[0]).toMatchObject({ examName: 'Term 1', percentage: 93.33, grade: 'A', outcome: 'PASS' });
      expect(found.results[0].subjects[0]).not.toHaveProperty('paperId');

      const miss = fails(
        await lookup({ instituteCode: schoolCode, studentCode: ids.a1Code, dateOfBirth: '2014-05-18' }),
        404,
        'NOT_FOUND',
      );
      const unknown = fails(
        await lookup({ instituteCode: 'INST-99999999', studentCode: ids.a1Code, dateOfBirth: '2014-05-17' }),
        404,
        'NOT_FOUND',
      );
      expect(unknown.message).toBe(miss.message);
      fails(await lookup({ instituteCode: schoolCode, studentCode: ids.a1Code }), 400, 'VALIDATION_ERROR');

      const verified = ok(await publicApi().get(`/api/v1/public/results/verify/${schoolCode}/${ids.code1}`));
      expect(verified).toMatchObject({ valid: true, studentName: 'Asha Fictional', examName: 'Term 1', grade: 'A' });
      fails(await publicApi().get(`/api/v1/public/results/verify/${schoolCode}/AAAAAAAAAAAA`), 404);
    });

    it('withdraws a publication (kept on record, superseded) and publishes a corrected round', async () => {
      const term = await exam(school, ids.term);
      fails(
        await call(school, 'post', `/exams/${ids.term}/withdraw`).send({ version: term.version }),
        400,
        'VALIDATION_ERROR',
      );
      const withdrawn = ok(
        await call(school, 'post', `/exams/${ids.term}/withdraw`).send({
          version: term.version,
          reason: 'Maths recheck for Dev',
        }),
      );
      expect(withdrawn).toMatchObject({ status: 'REVIEW', publishedAt: null, publicationRound: 1 });
      const old = ok(await publicApi().get(`/api/v1/public/results/verify/${schoolCode}/${ids.code1}`));
      expect(old.valid).toBe(false);
      fails(
        await publicApi()
          .post('/api/v1/public/results/lookup')
          .send({ instituteCode: schoolCode, studentCode: ids.a1Code, dateOfBirth: '2014-05-17' }),
        404,
      );

      const reopened = ok(
        await call(school, 'post', `/exams/${ids.term}/status`).send({
          status: 'MARKS_ENTRY',
          version: withdrawn.version,
        }),
      );
      const devRow = ok(await sheet(school, ids.mathsPaper, { sectionId: ids.sixB })).students[0];
      ok(
        await save(school, ids.mathsPaper, { sectionId: ids.sixB }, [
          { studentId: ids.b1, marks: 35, version: devRow.version },
        ]),
      );
      const review = ok(
        await call(school, 'post', `/exams/${ids.term}/status`).send({ status: 'REVIEW', version: reopened.version }),
      );
      const second = ok(await call(school, 'post', `/exams/${ids.term}/publish`).send({ version: review.version }));
      expect(second.publicationRound).toBe(2);
      const data = ok(await call(school, 'get', `/exams/${ids.term}/results`));
      const dev = data.results.find((r) => r.studentId === ids.b1);
      expect(dev).toMatchObject({ round: 2, outcome: 'PASS', totalMarks: 84.5 });
      expect(data.results.find((r) => r.studentId === ids.a1).verificationCode).not.toBe(ids.code1);
      const history = await asDb(
        school,
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE superseded_at IS NOT NULL)::int AS superseded
           FROM edu.exam_results WHERE exam_id = $1`,
        [ids.term],
      );
      expect(history).toEqual({ total: 8, superseded: 4 });
    });
  });

  describe(`coaching batches and isolation (${mode})`, () => {
    it('targets a course (every batch) or one batch, with one marks sheet per batch', async () => {
      const course = await created(call(coaching, 'post', '/academics/courses').send({ name: 'JEE Prep' }));
      const batch = async (name) =>
        (await created(call(coaching, 'post', '/academics/batches').send({ courseId: course.id, name }))).id;
      const morning = await batch('Morning');
      const evening = await batch('Evening');
      const stranger = await created(call(coaching, 'post', '/academics/courses').send({ name: 'NEET Prep' }));
      const physics = (
        await created(call(coaching, 'post', '/academics/subjects').send({ name: 'Physics', courseId: course.id }))
      ).id;
      for (const [name, batchId] of [
        ['Esha Fictional', morning],
        ['Farhan Fictional', evening],
      ]) {
        await created(call(coaching, 'post', '/students').send({ fullName: name, courseId: course.id, batchId }));
      }
      const mock = await created(
        call(coaching, 'post', '/exams').send({
          name: 'Mock 1',
          examType: 'MOCK',
          courseId: course.id,
          startsOn: '2026-10-01',
          endsOn: '2026-10-01',
        }),
      );
      expect(mock).toMatchObject({ targetName: 'JEE Prep', studentCount: 2, gradingScaleId: null });
      await created(
        call(coaching, 'post', `/exams/${mock.id}/papers`).send({ subjectId: physics, maxMarks: 120, passMarks: 40 }),
      );
      ok(await call(coaching, 'post', `/exams/${mock.id}/status`).send({ status: 'MARKS_ENTRY', version: 1 }));
      const sheets = ok(await call(coaching, 'get', `/exams/${mock.id}/sheets`));
      expect(sheets.map((s) => s.groupName).sort()).toEqual(['JEE Prep – Evening', 'JEE Prep – Morning']);

      const one = await created(
        call(coaching, 'post', '/exams').send({
          name: 'Morning test',
          courseId: course.id,
          batchId: morning,
          startsOn: '2026-10-02',
          endsOn: '2026-10-02',
        }),
      );
      expect(one).toMatchObject({ targetName: 'JEE Prep – Morning', studentCount: 1 });
      fails(
        await call(coaching, 'post', '/exams').send({
          name: 'Wrong',
          courseId: stranger.id,
          batchId: morning,
          startsOn: '2026-10-02',
          endsOn: '2026-10-02',
        }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('keeps exams, marks and results inside their institute', async () => {
      fails(await call(coaching, 'get', `/exams/${ids.term}`), 404, 'NOT_FOUND');
      fails(await call(coaching, 'get', `/exams/${ids.term}/results`), 404, 'NOT_FOUND');
      fails(
        await call(coaching, 'put', `/exams/${ids.term}/papers/${ids.mathsPaper}/marks`).send({
          sectionId: ids.sixA,
          entries: [{ studentId: ids.a1, marks: 1 }],
        }),
        404,
      );
      expect(ok(await call(coaching, 'get', '/exams')).some((e) => e.id === ids.term)).toBe(false);
      fails(
        await call(coaching, 'post', '/exams').send({
          name: 'Steal',
          standardId: ids.class6,
          startsOn: '2026-09-01',
          endsOn: '2026-09-01',
        }),
        400,
        'VALIDATION_ERROR',
      );
    });
  });
};
