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
import { makePdf } from '../helpers/files.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 5B (homework and assignments): who may set homework, attachments, submissions recorded by staff,
 * lateness, review with marks and feedback, return for redo, closing, the dashboard block, and isolation.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineHomeworkSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let other;
  let maths; // teaches Maths in 6A
  let classTeacher; // class teacher of 6B, no subject allocation
  let colleague; // a second Maths teacher of 6A
  let accountant; // staff without homework rights
  const ids = {};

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
  const addTeacher = async (client, name, permissions) => {
    const email = `hw-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(call(client, 'post', '/teachers').send({ fullName: name, email, permissions }));
    return { instituteId: client.instituteId, token: await tenantLogin(email), id: t.id };
  };
  const tomorrow = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const setHomework = (client, body) =>
    call(client, 'post', '/homework').send({ title: 'Fractions worksheet', dueAt: tomorrow(), ...body });
  const upload = (client, path, buffer, fileName) =>
    call(client, 'post', path).attach('file', buffer, { filename: fileName, contentType: 'application/octet-stream' });
  const roster = async (client, homeworkId) =>
    ok(await call(client, 'get', `/homework/${homeworkId}/submissions`)).students;
  const stateOf = (students, studentId) => students.find((s) => s.studentId === studentId);

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'hwa', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'hwb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.session = (
      await created(
        call(school, 'post', '/academics/sessions').send({
          name: '2026-27',
          startsOn: '2026-04-01',
          endsOn: '2027-03-31',
          isCurrent: true,
        }),
      )
    ).id;
    ids.class6 = (
      await created(call(school, 'post', '/academics/standards').send({ name: 'Class 6', displayOrder: 6 }))
    ).id;
    ids.class7 = (
      await created(call(school, 'post', '/academics/standards').send({ name: 'Class 7', displayOrder: 7 }))
    ).id;
    const section = async (standardId, name) =>
      (await created(call(school, 'post', '/academics/sections').send({ standardId, name }))).id;
    ids.sixA = await section(ids.class6, 'A');
    ids.sixB = await section(ids.class6, 'B');
    const subject = async (name, standardId) =>
      (await created(call(school, 'post', '/academics/subjects').send({ name, ...(standardId && { standardId }) }))).id;
    ids.maths = await subject('Maths', ids.class6);
    ids.science7 = await subject('Science', ids.class7);
    ids.english = await subject('English');
    const student = async (name, sectionId) =>
      (
        await created(
          call(school, 'post', '/students').send({
            fullName: name,
            academicSessionId: ids.session,
            standardId: ids.class6,
            sectionId,
          }),
        )
      ).id;
    ids.a1 = await student('Asha Fictional', ids.sixA);
    ids.a2 = await student('Bilal Fictional', ids.sixA);
    ids.a3 = await student('Chitra Fictional', ids.sixA);
    ids.b1 = await student('Dev Fictional', ids.sixB);

    const homeworkRights = ['academic:view_assigned_classes', 'academic:manage_assignments'];
    maths = await addTeacher(school, 'Fictional Maths Teacher', homeworkRights);
    classTeacher = await addTeacher(school, 'Fictional Class Teacher', homeworkRights);
    colleague = await addTeacher(school, 'Fictional Second Maths Teacher', homeworkRights);
    const accountantEmail = `hw-acc-${randomUUID().slice(0, 8)}@example.com`;
    await created(
      call(school, 'post', '/users').send({
        fullName: 'Fictional Accountant',
        email: accountantEmail,
        roleCode: 'ACCOUNTANT',
        allBranches: true,
      }),
    );
    accountant = { instituteId: school.instituteId, token: await tenantLogin(accountantEmail) };
    await created(
      call(school, 'post', `/teachers/${maths.id}/allocations`).send({ subjectId: ids.maths, sectionId: ids.sixA }),
    );
    await created(
      call(school, 'post', `/teachers/${colleague.id}/allocations`).send({ subjectId: ids.maths, sectionId: ids.sixA }),
    );
    ok(
      await call(school, 'patch', `/academics/sections/${ids.sixB}`).send({
        version: 1,
        classTeacherId: classTeacher.id,
      }),
    );
  });

  afterAll(disconnectDatabase);

  describe(`setting homework (${mode})`, () => {
    it('lets the owner set homework for any class, with checked input', async () => {
      const hw = await created(
        setHomework(school, {
          sectionId: ids.sixA,
          subjectId: ids.maths,
          instructions: 'Exercise 3.2, questions 1-10.',
          maxMarks: 10,
        }),
      );
      expect(hw).toMatchObject({
        kind: 'HOMEWORK',
        groupName: 'Class 6 – A',
        subjectName: 'Maths',
        status: 'OPEN',
        maxMarks: 10,
        allowLate: false,
        studentCount: 3,
        submittedCount: 0,
        toReviewCount: 0,
        attachments: [],
      });
      ids.ownerHw = hw.id;

      fails(await setHomework(school, { sectionId: ids.sixA, subjectId: ids.science7 }), 400, 'VALIDATION_ERROR');
      fails(
        await setHomework(school, { sectionId: ids.sixA, subjectId: ids.maths, dueAt: '2020-01-01T10:00:00Z' }),
        400,
        'VALIDATION_ERROR',
      );
      fails(await setHomework(school, { subjectId: ids.maths }), 400, 'VALIDATION_ERROR');
      fails(await setHomework(school, { sectionId: randomUUID(), subjectId: ids.maths }), 404);
    });

    it('lets a teacher set homework only for a subject they teach, or in their own section', async () => {
      const own = await created(
        setHomework(maths, { sectionId: ids.sixA, subjectId: ids.maths, kind: 'ASSIGNMENT', maxMarks: 20 }),
      );
      ids.mathsHw = own.id;
      fails(await setHomework(maths, { sectionId: ids.sixB, subjectId: ids.maths }), 403, 'OUT_OF_SCOPE');
      fails(await setHomework(maths, { sectionId: ids.sixA, subjectId: ids.english }), 403, 'OUT_OF_SCOPE');
      // A class teacher sets homework in their section for any of its subjects.
      ids.classHw = (await created(setHomework(classTeacher, { sectionId: ids.sixB, subjectId: ids.english }))).id;
      fails(await setHomework(classTeacher, { sectionId: ids.sixA, subjectId: ids.english }), 403, 'OUT_OF_SCOPE');
      // Staff without homework rights cannot set or see homework.
      fails(await setHomework(accountant, { sectionId: ids.sixA, subjectId: ids.maths }), 403, 'FORBIDDEN');
      fails(await call(accountant, 'get', '/homework'), 403, 'FORBIDDEN');
    });

    it('lists only the homework of classes in scope', async () => {
      const titles = async (client, query = '') =>
        ok(await call(client, 'get', `/homework${query}`))
          .map((h) => h.id)
          .sort();
      expect(await titles(school)).toEqual([ids.ownerHw, ids.mathsHw, ids.classHw].sort());
      expect(await titles(maths)).toEqual([ids.ownerHw, ids.mathsHw].sort());
      expect(await titles(maths, '?mine=true')).toEqual([ids.mathsHw]);
      expect(await titles(classTeacher)).toEqual([ids.classHw]);
      expect(await titles(colleague)).toEqual([ids.ownerHw, ids.mathsHw].sort());
      expect(await titles(school, `?sectionId=${ids.sixB}`)).toEqual([ids.classHw]);
      fails(await call(classTeacher, 'get', `/homework/${ids.mathsHw}`), 403, 'OUT_OF_SCOPE');
    });

    it('edits with a version and refuses a past deadline', async () => {
      const hw = ok(
        await call(maths, 'patch', `/homework/${ids.mathsHw}`).send({ version: 1, title: 'Algebra project' }),
      );
      expect(hw).toMatchObject({ title: 'Algebra project', version: 2 });
      fails(
        await call(maths, 'patch', `/homework/${ids.mathsHw}`).send({ version: 1, title: 'Stale' }),
        409,
        'STALE_RESOURCE',
      );
      fails(
        await call(maths, 'patch', `/homework/${ids.mathsHw}`).send({ version: 2, dueAt: '2020-01-01T00:00:00Z' }),
        400,
        'VALIDATION_ERROR',
      );
      fails(await call(classTeacher, 'patch', `/homework/${ids.mathsHw}`).send({ version: 2, title: 'Mine now' }), 403);
    });
  });

  describe(`attachments (${mode})`, () => {
    it('stores attachments privately and gives signed download links', async () => {
      const hw = ok(await upload(maths, `/homework/${ids.mathsHw}/attachments`, makePdf(), 'project brief.pdf'), 201);
      expect(hw.attachments).toHaveLength(1);
      expect(hw.attachments[0]).toMatchObject({ fileName: 'project brief.pdf', contentType: 'application/pdf' });
      ids.attachment = hw.attachments[0];

      fails(
        await upload(maths, `/homework/${ids.mathsHw}/attachments`, Buffer.from('<script>x</script>'), 'a.pdf'),
        415,
        'UNSUPPORTED_FILE_TYPE',
      );
      fails(await upload(classTeacher, `/homework/${ids.mathsHw}/attachments`, makePdf(), 'x.pdf'), 403);

      // Anyone who can see the class may download.
      const link = ok(await call(colleague, 'get', `/homework/${ids.mathsHw}/files/${ids.attachment.id}/download`));
      const file = await request(app).get(link.url).buffer(true);
      expect(file.status).toBe(200);
      expect(file.headers['content-disposition']).toMatch(/^attachment; filename="project brief\.pdf"$/);
      fails(await call(classTeacher, 'get', `/homework/${ids.mathsHw}/files/${ids.attachment.id}/download`), 403);
    });

    it('removes an attachment with its version', async () => {
      const extra = ok(await upload(maths, `/homework/${ids.mathsHw}/attachments`, makePdf(), 'extra.pdf'), 201)
        .attachments[1];
      ok(await call(maths, 'delete', `/homework/${ids.mathsHw}/files/${extra.id}`).send({ version: extra.version }));
      const hw = ok(await call(maths, 'get', `/homework/${ids.mathsHw}`));
      expect(hw.attachments.map((a) => a.id)).toEqual([ids.attachment.id]);
      fails(await call(maths, 'delete', `/homework/${ids.mathsHw}/files/${extra.id}`).send({ version: 2 }), 404);
    });
  });

  describe(`submissions and review (${mode})`, () => {
    it('lists every student of the class as pending before anyone submits', async () => {
      const students = await roster(maths, ids.mathsHw);
      expect(students.map((s) => [s.fullName, s.state])).toEqual([
        ['Asha Fictional', 'PENDING'],
        ['Bilal Fictional', 'PENDING'],
        ['Chitra Fictional', 'PENDING'],
      ]);
    });

    it('records work handed in, with files, only for students of the class', async () => {
      const sub = ok(
        await call(maths, 'put', `/homework/${ids.mathsHw}/submissions/${ids.a1}`).send({ answerText: 'x = 4' }),
      );
      expect(sub).toMatchObject({ status: 'SUBMITTED', answerText: 'x = 4', isLate: false, version: 1, files: [] });
      fails(
        await call(maths, 'put', `/homework/${ids.mathsHw}/submissions/${ids.b1}`).send({}),
        400,
        'VALIDATION_ERROR',
      );

      const withFile = ok(
        await upload(maths, `/homework/${ids.mathsHw}/submissions/${ids.a1}/files`, makePdf(), 'asha.pdf'),
        201,
      );
      expect(withFile.files.map((f) => f.fileName)).toEqual(['asha.pdf']);
      fails(
        await upload(maths, `/homework/${ids.mathsHw}/submissions/${ids.a2}/files`, makePdf(), 'b.pdf'),
        409,
        'INVALID_STATE_TRANSITION',
      );
      // A second change needs the current version.
      fails(
        await call(maths, 'put', `/homework/${ids.mathsHw}/submissions/${ids.a1}`).send({ answerText: 'x = 5' }),
        400,
      );
      const students = await roster(maths, ids.mathsHw);
      expect(stateOf(students, ids.a1)).toMatchObject({ state: 'SUBMITTED', fileCount: 1 });
      const hw = ok(await call(maths, 'get', `/homework/${ids.mathsHw}`));
      expect(hw).toMatchObject({ submittedCount: 1, toReviewCount: 1 });
    });

    it('reviews with marks within the maximum, and returns work for redo with feedback', async () => {
      const path = `/homework/${ids.mathsHw}/submissions/${ids.a1}`;
      fails(await call(maths, 'post', `${path}/review`).send({ outcome: 'REVIEWED', marks: 21, version: 1 }), 400);
      fails(await call(maths, 'post', `${path}/review`).send({ outcome: 'RETURNED', version: 1 }), 400);
      const returned = ok(
        await call(maths, 'post', `${path}/review`).send({
          outcome: 'RETURNED',
          feedback: 'Show your working.',
          version: 1,
        }),
      );
      expect(returned).toMatchObject({ status: 'RETURNED', feedback: 'Show your working.', version: 2 });

      // Handed in again after the redo.
      const again = ok(await call(maths, 'put', path).send({ answerText: 'x = 4 (2x = 8)', version: 2 }));
      expect(again).toMatchObject({ status: 'SUBMITTED', version: 3 });

      const reviewed = ok(
        await call(maths, 'post', `${path}/review`).send({
          outcome: 'REVIEWED',
          marks: 18.5,
          feedback: 'Well done.',
          version: 3,
        }),
      );
      expect(reviewed).toMatchObject({ status: 'REVIEWED', marks: 18.5, feedback: 'Well done.', version: 4 });
      fails(
        await call(maths, 'put', path).send({ answerText: 'late change', version: 4 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(
        await call(maths, 'post', `${path}/review`).send({ outcome: 'REVIEWED', marks: 10, version: 3 }),
        409,
        'STALE_RESOURCE',
      );
      // Not submitted yet: nothing to review.
      fails(
        await call(maths, 'post', `/homework/${ids.mathsHw}/submissions/${ids.a2}/review`).send({
          outcome: 'REVIEWED',
          version: 1,
        }),
        409,
      );
    });

    it('keeps the maximum marks above marks already given and needs a maximum for marks', async () => {
      fails(
        await call(maths, 'patch', `/homework/${ids.mathsHw}`).send({ version: 2, maxMarks: 15 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      ok(await call(school, 'put', `/homework/${ids.classHw}/submissions/${ids.b1}`).send({}));
      fails(
        await call(classTeacher, 'post', `/homework/${ids.classHw}/submissions/${ids.b1}/review`).send({
          outcome: 'REVIEWED',
          marks: 5,
          version: 1,
        }),
        400,
      );
    });

    it('flags late work after the deadline and shows missing students', async () => {
      await withRoutedInstituteTransaction({ instituteId: school.instituteId, actor: 'test:deadline' }, () =>
        queryOne(`UPDATE edu.homework SET due_at = now() - interval '1 hour' WHERE id = $1 RETURNING id`, [
          ids.mathsHw,
        ]),
      );
      const late = ok(await call(maths, 'put', `/homework/${ids.mathsHw}/submissions/${ids.a2}`).send({}));
      expect(late).toMatchObject({ status: 'SUBMITTED', isLate: true });
      const students = await roster(maths, ids.mathsHw);
      expect(students.map((s) => s.state)).toEqual(['REVIEWED', 'SUBMITTED', 'MISSING']);
    });

    it('stops submissions once the homework is closed', async () => {
      const hw = ok(await call(maths, 'get', `/homework/${ids.mathsHw}`));
      ok(await call(maths, 'patch', `/homework/${ids.mathsHw}`).send({ version: hw.version, status: 'CLOSED' }));
      fails(
        await call(maths, 'put', `/homework/${ids.mathsHw}/submissions/${ids.a3}`).send({}),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const closed = ok(await call(school, 'get', `/homework?status=CLOSED`));
      expect(closed.map((h) => h.id)).toEqual([ids.mathsHw]);
    });
  });

  describe(`dashboard and isolation (${mode})`, () => {
    it('shows homework waiting for review to its teacher and to academic managers', async () => {
      const teacherBlock = ok(await call(maths, 'get', '/dashboard')).blocks.homework;
      expect(teacherBlock).toMatchObject({ open: 0, toReview: 1 });
      const ownerBlock = ok(await call(school, 'get', '/dashboard')).blocks.homework;
      expect(ownerBlock).toMatchObject({ open: 2, toReview: 2 });
      expect(ok(await call(accountant, 'get', '/dashboard')).blocks.homework).toBeUndefined();
    });

    it('keeps homework inside its institute', async () => {
      fails(await call(other, 'get', `/homework/${ids.mathsHw}`), 404);
      fails(await call(other, 'get', `/homework/${ids.mathsHw}/submissions`), 404);
      expect(ok(await call(other, 'get', '/homework'))).toEqual([]);
      fails(
        await call(other, 'post', `/homework/${ids.mathsHw}/submissions/${ids.a3}/review`).send({
          outcome: 'REVIEWED',
          version: 1,
        }),
        404,
      );
    });

    it('archives homework and hides it', async () => {
      const hw = ok(await call(school, 'get', `/homework/${ids.ownerHw}`));
      ok(await call(maths, 'delete', `/homework/${ids.ownerHw}`).send({ version: hw.version }));
      fails(await call(school, 'get', `/homework/${ids.ownerHw}`), 404);
    });

    it('is unavailable when the assignments module is disabled', async () => {
      const off = await asOperator(operatorToken, 'put', `/institutes/${school.instituteId}/modules`).send({
        modules: [{ moduleCode: 'assignments', state: 'DISABLED' }],
      });
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      fails(await call(school, 'get', '/homework'), 403, 'MODULE_DISABLED');
      expect(ok(await call(school, 'get', '/dashboard')).blocks.homework).toBeUndefined();
    });
  });
};
