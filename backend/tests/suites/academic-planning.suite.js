import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryRows } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { runSeed } from '../../src/scripts/seed.js';
import { addDays, todayInIndia } from '../../src/shared/utils/date.util.js';
import { isoWeekday } from '../../src/modules/timetable/timetable.service.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 5A (academic management): class teachers, timetables and batch schedules with clash checks, the
 * academic calendar (holidays block attendance), promotion with history, and roll numbers.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineAcademicPlanningSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let coaching;
  let teacher;
  let teacher2;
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
  const addTeacher = async (client, name, permissions = ['academic:mark_student_attendance']) => {
    const email = `plan-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(call(client, 'post', '/teachers').send({ fullName: name, email, permissions }));
    return { instituteId: client.instituteId, token: await tenantLogin(email), id: t.id };
  };
  const period = (client, body) => call(client, 'post', '/timetable').send(body);

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'plana', env.DEDICATED_MIGRATION_DATABASE_URL, 'SCHOOL');
    coaching = await provision(plans.GROWTH.id, 'planb', env.DEDICATED_MIGRATION_DATABASE_URL_2, 'COACHING');

    const sessions = (name, startsOn, endsOn, isCurrent) =>
      created(call(school, 'post', '/academics/sessions').send({ name, startsOn, endsOn, isCurrent }));
    ids.session = (await sessions('2026-27', '2026-04-01', '2027-03-31', true)).id;
    ids.nextSession = (await sessions('2027-28', '2027-04-01', '2028-03-31', false)).id;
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
    ids.sevenA = await section(ids.class7, 'A');
    ids.maths6 = (
      await created(call(school, 'post', '/academics/subjects').send({ name: 'Maths', standardId: ids.class6 }))
    ).id;
    ids.science7 = (
      await created(call(school, 'post', '/academics/subjects').send({ name: 'Science', standardId: ids.class7 }))
    ).id;
    ids.english = (await created(call(school, 'post', '/academics/subjects').send({ name: 'English' }))).id;
    ids.students = [];
    for (const name of ['Zara Fictional', 'Aman Fictional', 'Meera Fictional']) {
      ids.students.push(
        (
          await created(
            call(school, 'post', '/students').send({
              fullName: name,
              academicSessionId: ids.session,
              standardId: ids.class6,
              sectionId: ids.sixA,
            }),
          )
        ).id,
      );
    }
    teacher = await addTeacher(school, 'Fictional Class Teacher');
    teacher2 = await addTeacher(school, 'Fictional Second Teacher');

    ids.course = (await created(call(coaching, 'post', '/academics/courses').send({ name: 'JEE Foundation' }))).id;
    ids.batch = (
      await created(
        call(coaching, 'post', '/academics/batches').send({
          courseId: ids.course,
          name: 'Morning',
          startTime: '07:00',
          endTime: '10:00',
          daysOfWeek: [1, 3, 5],
        }),
      )
    ).id;
    ids.physics = (
      await created(call(coaching, 'post', '/academics/subjects').send({ name: 'Physics', courseId: ids.course }))
    ).id;
  });

  afterAll(disconnectDatabase);

  describe(`class teachers (${mode})`, () => {
    it('sets one class teacher per section and gives them the section', async () => {
      // Before: the teacher has no class.
      fails(await call(teacher, 'get', `/students/${ids.students[0]}`), 404);
      const section = ok(
        await call(school, 'patch', `/academics/sections/${ids.sixA}`).send({ version: 1, classTeacherId: teacher.id }),
      );
      expect(section).toMatchObject({ classTeacherId: teacher.id, version: 2 });
      // A teacher leads at most one section.
      fails(
        await call(school, 'patch', `/academics/sections/${ids.sixB}`).send({ version: 1, classTeacherId: teacher.id }),
        409,
        'DUPLICATE_RESOURCE',
      );
      fails(
        await call(school, 'patch', `/academics/sections/${ids.sixB}`).send({
          version: 1,
          classTeacherId: '00000000-0000-4000-8000-000000000000',
        }),
        400,
        'VALIDATION_ERROR',
      );
      // The class teacher now sees the section's students and can take its attendance.
      ok(await call(teacher, 'get', `/students/${ids.students[0]}`));
      const groups = ok(await call(teacher, 'get', '/attendance/groups'));
      expect(groups.map((g) => g.sectionId)).toEqual([ids.sixA]);
    });
  });

  describe(`timetable and batch schedules (${mode})`, () => {
    it('adds periods and refuses subjects of another class', async () => {
      const first = ok(
        await period(school, {
          sectionId: ids.sixA,
          dayOfWeek: 1,
          startsAt: '09:00',
          endsAt: '09:45',
          subjectId: ids.maths6,
          teacherId: teacher2.id,
          room: '101',
        }),
        201,
      );
      expect(first).toMatchObject({
        dayOfWeek: 1,
        startsAt: '09:00',
        endsAt: '09:45',
        subjectName: 'Maths',
        teacherName: 'Fictional Second Teacher',
        groupName: 'Class 6 – A',
        version: 1,
      });
      ids.period = first;
      fails(
        await period(school, {
          sectionId: ids.sixA,
          dayOfWeek: 1,
          startsAt: '10:00',
          endsAt: '10:45',
          subjectId: ids.science7,
        }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await period(school, {
          sectionId: ids.sixA,
          dayOfWeek: 1,
          startsAt: '10:00',
          endsAt: '09:00',
          subjectId: ids.english,
        }),
        400,
      );
      // An institute-wide subject fits any class.
      ok(
        await period(school, {
          sectionId: ids.sixA,
          dayOfWeek: 1,
          startsAt: '10:00',
          endsAt: '10:45',
          subjectId: ids.english,
        }),
        201,
      );
    });

    it('refuses clashes for the class, the teacher and the room', async () => {
      const clash = (body) =>
        period(school, { dayOfWeek: 1, startsAt: '09:30', endsAt: '10:15', subjectId: ids.english, ...body });
      const group = fails(await clash({ sectionId: ids.sixA }), 409, 'SCHEDULE_CONFLICT');
      expect(group.message).toContain('Class 6 – A already has a period on Monday');
      const busy = fails(await clash({ sectionId: ids.sixB, teacherId: teacher2.id }), 409, 'SCHEDULE_CONFLICT');
      expect(busy.message).toContain('teacher already teaches');
      const room = fails(await clash({ sectionId: ids.sixB, room: '101' }), 409, 'SCHEDULE_CONFLICT');
      expect(room.message).toContain('Room 101');
      // Back-to-back periods and another day are fine.
      ok(
        await period(school, {
          sectionId: ids.sixB,
          dayOfWeek: 1,
          startsAt: '09:45',
          endsAt: '10:30',
          subjectId: ids.maths6,
          teacherId: teacher2.id,
          room: '101',
        }),
        201,
      );
      ok(await clash({ sectionId: ids.sixB, dayOfWeek: 2, teacherId: teacher2.id, room: '101' }), 201);
    });

    it('gives the teacher the subject in that class (allocation)', async () => {
      const detail = ok(await call(school, 'get', `/teachers/${teacher2.id}`));
      expect(detail.allocations.map((a) => [a.subjectName, a.groupName]).sort()).toEqual([
        ['English', 'Class 6 – B'],
        ['Maths', 'Class 6 – A'],
        ['Maths', 'Class 6 – B'],
      ]);
      // The timetable gave teacher2 both sections, so attendance lists them.
      const groups = ok(await call(teacher2, 'get', '/attendance/groups'));
      expect(groups.map((g) => g.sectionId).sort()).toEqual([ids.sixA, ids.sixB].sort());
    });

    it('updates and deletes periods with versions, re-checking clashes', async () => {
      const path = `/timetable/${ids.period.id}`;
      fails(
        await call(school, 'patch', path).send({ version: 1, startsAt: '10:00', endsAt: '10:30' }),
        409,
        'SCHEDULE_CONFLICT',
      );
      const moved = ok(await call(school, 'patch', path).send({ version: 1, startsAt: '08:15', endsAt: '09:00' }));
      expect(moved).toMatchObject({ startsAt: '08:15', endsAt: '09:00', version: 2 });
      fails(await call(school, 'patch', path).send({ version: 1, room: '102' }), 409, 'STALE_RESOURCE');
      fails(await call(school, 'patch', path).send({ version: 2, endsAt: '08:00' }), 400);
      fails(await call(school, 'delete', path).send({ version: 1 }), 409, 'STALE_RESOURCE');
      ok(await call(school, 'delete', path).send({ version: 2 }));
      fails(await call(school, 'delete', path).send({ version: 2 }), 404);
    });

    it('shows a class its week and a teacher their own periods', async () => {
      const week = ok(await call(school, 'get', `/timetable?sectionId=${ids.sixA}`));
      expect(week.label).toBe('Class 6 – A');
      expect(week.entries.map((e) => e.startsAt)).toEqual(['10:00']);
      const mine = ok(await call(teacher2, 'get', '/timetable/mine'));
      expect(mine.today).toBe(isoWeekday(todayInIndia()));
      expect(mine.entries.every((e) => e.teacherName === 'Fictional Second Teacher')).toBe(true);
      expect(mine.entries.map((e) => `${e.dayOfWeek} ${e.startsAt}`)).toEqual(['1 09:45', '2 09:30']);
      // The class teacher (6A) may read 6A's timetable, not 7A's; teachers can't edit.
      ok(await call(teacher, 'get', `/timetable?sectionId=${ids.sixA}`));
      fails(await call(teacher, 'get', `/timetable?sectionId=${ids.sevenA}`), 403, 'OUT_OF_SCOPE');
      fails(
        await period(teacher, {
          sectionId: ids.sixA,
          dayOfWeek: 3,
          startsAt: '09:00',
          endsAt: '09:30',
          subjectId: ids.english,
        }),
        403,
      );
      fails(await call(school, 'get', '/timetable'), 400);
    });

    it('schedules coaching batches the same way and keeps institutes apart', async () => {
      const slot = ok(
        await period(coaching, {
          batchId: ids.batch,
          dayOfWeek: 1,
          startsAt: '07:00',
          endsAt: '08:30',
          subjectId: ids.physics,
        }),
        201,
      );
      expect(slot.groupName).toBe('JEE Foundation – Morning');
      fails(
        await period(coaching, {
          batchId: ids.batch,
          dayOfWeek: 1,
          startsAt: '08:00',
          endsAt: '09:00',
          subjectId: ids.physics,
        }),
        409,
        'SCHEDULE_CONFLICT',
      );
      fails(await call(coaching, 'get', `/timetable?sectionId=${ids.sixA}`), 404);
      ok(await call(coaching, 'patch', `/timetable/${slot.id}`).send({ version: 1, room: 'Lab' }));
      fails(await call(school, 'patch', `/timetable/${slot.id}`).send({ version: 2, room: 'Mine' }), 404);
      fails(
        await period(school, {
          batchId: ids.batch,
          dayOfWeek: 2,
          startsAt: '07:00',
          endsAt: '08:00',
          subjectId: ids.english,
        }),
        404,
      );
    });
  });

  describe(`academic calendar (${mode})`, () => {
    const today = todayInIndia();

    it('stores events for every branch and blocks attendance on holidays', async () => {
      const holiday = ok(
        await call(school, 'post', '/calendar').send({
          title: 'Fictional Founders Day',
          kind: 'HOLIDAY',
          startsOn: today,
          endsOn: today,
          academicSessionId: ids.session,
        }),
        201,
      );
      expect(holiday).toMatchObject({ branchId: null, kind: 'HOLIDAY', startsOn: today, version: 1 });
      ids.holiday = holiday;
      const entries = ids.students.map((studentId) => ({ studentId, status: 'PRESENT' }));
      const blocked = fails(
        await call(teacher, 'post', '/attendance').send({ date: today, sectionId: ids.sixA, entries }),
        409,
        'HOLIDAY',
      );
      expect(blocked.message).toContain('Fictional Founders Day');
      // An exam day is not a holiday.
      ok(
        await call(school, 'patch', `/calendar/${holiday.id}`).send({
          version: 1,
          kind: 'EXAM',
          title: 'Fictional Unit Test',
        }),
      );
      ok(await call(teacher, 'post', '/attendance').send({ date: today, sectionId: ids.sixA, entries }));
    });

    it('lists events in a range for every member, and validates them', async () => {
      ok(
        await call(school, 'post', '/calendar').send({
          title: 'Fictional Winter Break',
          kind: 'VACATION',
          startsOn: addDays(today, 10),
          endsOn: addDays(today, 20),
        }),
        201,
      );
      const listed = ok(await call(teacher, 'get', `/calendar?from=${today}&to=${addDays(today, 30)}`));
      expect(listed.map((e) => e.title)).toEqual(['Fictional Unit Test', 'Fictional Winter Break']);
      const inside = ok(await call(teacher, 'get', `/calendar?from=${addDays(today, 15)}&to=${addDays(today, 15)}`));
      expect(inside.map((e) => e.title)).toEqual(['Fictional Winter Break']);
      fails(
        await call(teacher, 'post', '/calendar').send({ title: 'No', kind: 'EVENT', startsOn: today, endsOn: today }),
        403,
      );
      fails(
        await call(school, 'post', '/calendar').send({
          title: 'Bad',
          kind: 'EVENT',
          startsOn: today,
          endsOn: addDays(today, -1),
        }),
        400,
      );
      fails(await call(school, 'get', `/calendar?from=${today}&to=${addDays(today, 500)}`), 400);
      expect(ok(await call(coaching, 'get', `/calendar?from=${today}&to=${addDays(today, 30)}`))).toEqual([]);
      fails(await call(coaching, 'patch', `/calendar/${ids.holiday.id}`).send({ version: 2, title: 'Mine' }), 404);
    });

    it('limits branch staff to their own branch', async () => {
      const east = await created(
        call(school, 'post', '/branches').send({ code: 'EAST', name: 'East Campus', branchType: 'SCHOOL' }),
      );
      const email = `plan-admin-${randomUUID().slice(0, 8)}@example.com`;
      await created(
        call(school, 'post', '/users').send({
          fullName: 'Fictional East Admin',
          email,
          roleCode: 'BRANCH_ADMIN',
          branchIds: [east.id],
        }),
      );
      const admin = { instituteId: school.instituteId, token: await tenantLogin(email) };
      const body = {
        title: 'Fictional Sports Day',
        kind: 'EVENT',
        startsOn: addDays(today, 5),
        endsOn: addDays(today, 5),
      };
      fails(await call(admin, 'post', '/calendar').send(body), 403, 'BRANCH_ACCESS_DENIED');
      const own = ok(await call(admin, 'post', '/calendar').send({ ...body, branchId: east.id }), 201);
      expect(own.branchName).toBe('East Campus');
      const [main] = ok(await call(school, 'get', '/branches')).filter((b) => b.id !== east.id);
      fails(await call(admin, 'post', '/calendar').send({ ...body, branchId: main.id }), 404);
      // The admin can't change the institute-wide event either.
      fails(
        await call(admin, 'delete', `/calendar/${ids.holiday.id}`).send({ version: 2 }),
        403,
        'BRANCH_ACCESS_DENIED',
      );
      // East's event is not on a main-branch member's calendar; institute-wide ones are on both.
      const teacherView = ok(await call(teacher, 'get', `/calendar?from=${today}&to=${addDays(today, 30)}`));
      expect(teacherView.map((e) => e.title)).not.toContain('Fictional Sports Day');
      const adminView = ok(await call(admin, 'get', `/calendar?from=${today}&to=${addDays(today, 30)}`));
      expect(adminView.map((e) => e.title)).toEqual([
        'Fictional Unit Test',
        'Fictional Sports Day',
        'Fictional Winter Break',
      ]);
    });
  });

  describe(`promotion and roll numbers (${mode})`, () => {
    it('assigns roll numbers by name', async () => {
      const res = ok(await call(school, 'post', '/students/roll-numbers').send({ sectionId: ids.sixA }));
      expect(res).toEqual({ label: 'Class 6 – A', assigned: 3 });
      const rows = await withRoutedInstituteTransaction({ instituteId: school.instituteId, actor: 'test:rolls' }, () =>
        queryRows(`SELECT full_name, roll_number FROM edu.students WHERE section_id = $1 ORDER BY roll_number`, [
          ids.sixA,
        ]),
      );
      expect(rows.map((r) => `${r.roll_number} ${r.full_name}`)).toEqual([
        '1 Aman Fictional',
        '2 Meera Fictional',
        '3 Zara Fictional',
      ]);
      fails(await call(teacher, 'post', '/students/roll-numbers').send({ sectionId: ids.sixA }), 403);
    });

    it('validates a promotion before changing anything', async () => {
      const [zara, aman, meera] = ids.students;
      const base = { fromSectionId: ids.sixA, toSessionId: ids.nextSession, toSectionId: ids.sevenA };
      fails(
        await call(school, 'post', '/students/promotions').send({
          ...base,
          toSectionId: ids.sixB,
          students: [{ studentId: zara, action: 'PROMOTE' }],
        }),
        400,
      );
      fails(
        await call(school, 'post', '/students/promotions').send({
          ...base,
          detainSectionId: ids.sevenA,
          students: [{ studentId: aman, action: 'DETAIN' }],
        }),
        400,
      );
      fails(
        await call(school, 'post', '/students/promotions').send({
          ...base,
          toSessionId: ids.session,
          students: [{ studentId: zara, action: 'PROMOTE' }],
        }),
        400,
      );
      // One student who is not in the section rejects the whole request.
      fails(
        await call(school, 'post', '/students/promotions').send({
          ...base,
          students: [
            { studentId: meera, action: 'PROMOTE' },
            { studentId: '00000000-0000-4000-8000-000000000000', action: 'PROMOTE' },
          ],
        }),
        400,
      );
      const unchanged = ok(await call(school, 'get', `/students/${meera}`));
      expect(unchanged.sectionId).toBe(ids.sixA);
    });

    it('promotes, detains and graduates in one step, with history', async () => {
      const [zara, aman, meera] = ids.students;
      const result = ok(
        await call(school, 'post', '/students/promotions').send({
          fromSectionId: ids.sixA,
          toSessionId: ids.nextSession,
          toSectionId: ids.sevenA,
          detainSectionId: ids.sixB,
          students: [
            { studentId: zara, action: 'PROMOTE' },
            { studentId: aman, action: 'DETAIN' },
            { studentId: meera, action: 'GRADUATE' },
          ],
        }),
      );
      expect(result).toEqual({ from: 'Class 6 – A', promoted: 1, detained: 1, graduated: 1 });
      expect(ok(await call(school, 'get', `/students/${zara}`))).toMatchObject({
        academicSessionId: ids.nextSession,
        standardId: ids.class7,
        sectionId: ids.sevenA,
        rollNumber: null,
        status: 'ACTIVE',
      });
      expect(ok(await call(school, 'get', `/students/${aman}`))).toMatchObject({
        academicSessionId: ids.nextSession,
        standardId: ids.class6,
        sectionId: ids.sixB,
      });
      expect(ok(await call(school, 'get', `/students/${meera}`))).toMatchObject({ status: 'ALUMNI' });

      const history = ok(await call(school, 'get', `/students/${zara}/promotions`));
      expect(history).toEqual([
        expect.objectContaining({
          action: 'PROMOTED',
          fromSession: '2026-27',
          fromClass: 'Class 6 – A',
          toSession: '2027-28',
          toClass: 'Class 7 – A',
        }),
      ]);
      const all = ok(await call(school, 'get', `/students/promotions?sessionId=${ids.session}`));
      expect(all.map((p) => p.action).sort()).toEqual(['DETAINED', 'GRADUATED', 'PROMOTED']);
      expect(ok(await call(coaching, 'get', '/students/promotions'))).toEqual([]);
    });

    it('moves a student out of a session only once', async () => {
      const aman = ids.students[1]; // detained into 6B of 2027-28
      const later = await created(
        call(school, 'post', '/academics/sessions').send({
          name: '2028-29',
          startsOn: '2028-04-01',
          endsOn: '2029-03-31',
        }),
      );
      const detain = (toSessionId) =>
        call(school, 'post', '/students/promotions').send({
          fromSectionId: ids.sixB,
          toSessionId,
          students: [{ studentId: aman, action: 'DETAIN' }],
        });
      ok(await detain(later.id)); // out of 2027-28
      ok(await detain(ids.nextSession)); // out of 2028-29, back into 2027-28 (a correction)
      fails(await detain(later.id), 409, 'DUPLICATE_RESOURCE'); // out of 2027-28 a second time
    });
  });

  describe(`dashboard (${mode})`, () => {
    it('shows the calendar to everyone and a teacher their periods today', async () => {
      const blocks = ok(await call(teacher2, 'get', '/dashboard')).blocks;
      expect(blocks.upcomingEvents.map((e) => e.title)).toContain('Fictional Winter Break');
      expect(Array.isArray(blocks.myPeriodsToday)).toBe(true);
      const ownerBlocks = ok(await call(school, 'get', '/dashboard')).blocks;
      expect(ownerBlocks).toHaveProperty('upcomingEvents');
      expect(ownerBlocks).not.toHaveProperty('myPeriodsToday');
    });
  });
};
