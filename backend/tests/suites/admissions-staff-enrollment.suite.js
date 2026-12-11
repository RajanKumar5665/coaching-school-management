import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { runSeed } from '../../src/scripts/seed.js';
import { todayInIndia } from '../../src/shared/utils/date.util.js';
import {
  asOperator,
  call,
  operatorLogin,
  provisionDedicatedInstitute,
  provisionInstitute,
  tenantLogin,
} from '../helpers/institute-fixture.js';

/**
 * Phase 5C: admission enquiries (counsellor, follow-ups, reminders, conversion), staff departments and
 * designations, multi-batch enrollment and configurable (daily or subject-wise) attendance, with isolation.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineAdmissionsStaffEnrollmentSuite = ({ mode }) => {
  let operatorToken;
  let coaching;
  let other;
  let teacher; // teaches Physics in the Weekend batch only
  const ids = {};
  const today = todayInIndia();
  const plusDays = (n) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url, 'COACHING')
      : provisionInstitute(operatorToken, planId, label, 'COACHING');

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

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    coaching = await provision(plans.GROWTH.id, 'encq', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'encr', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.course = (await created(call(coaching, 'post', '/academics/courses').send({ name: 'JEE Foundation' }))).id;
    const batch = async (name) =>
      (
        await created(
          call(coaching, 'post', '/academics/batches').send({
            courseId: ids.course,
            name,
            startTime: '07:00',
            endTime: '10:00',
            daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
          }),
        )
      ).id;
    ids.morning = await batch('Morning');
    ids.weekend = await batch('Weekend');
    const subject = async (name) =>
      (await created(call(coaching, 'post', '/academics/subjects').send({ name, courseId: ids.course }))).id;
    ids.physics = await subject('Physics');
    ids.chemistry = await subject('Chemistry');
    const student = async (name, batchId) =>
      (await created(call(coaching, 'post', '/students').send({ fullName: name, courseId: ids.course, batchId }))).id;
    ids.s1 = await student('Esha Fictional', ids.morning);
    ids.s2 = await student('Farhan Fictional', ids.weekend);

    const email = `enq-t-${randomUUID().slice(0, 8)}@example.com`;
    const t = await created(
      call(coaching, 'post', '/teachers').send({
        fullName: 'Fictional Physics Teacher',
        email,
        permissions: ['academic:view_assigned_classes', 'academic:mark_student_attendance'],
      }),
    );
    teacher = { instituteId: coaching.instituteId, token: await tenantLogin(email), id: t.id, memberId: t.memberId };
    await created(
      call(coaching, 'post', `/teachers/${t.id}/allocations`).send({ subjectId: ids.physics, batchId: ids.weekend }),
    );
  });

  afterAll(disconnectDatabase);

  describe(`admission enquiries (${mode})`, () => {
    it('records an enquiry with a counsellor and refuses bad input and duplicates', async () => {
      const counsellors = ok(await call(coaching, 'get', '/enquiries/counsellors'));
      expect(counsellors.length).toBeGreaterThan(0);
      expect(counsellors.some((c) => c.memberId === teacher.memberId)).toBe(false);
      ids.counsellor = counsellors[0].memberId;

      const base = { studentName: 'Gauri Fictional', guardianName: 'Fictional Parent', source: 'WALK_IN' };
      fails(await call(coaching, 'post', '/enquiries').send({ ...base, phone: '12345' }), 400, 'VALIDATION_ERROR');
      fails(
        await call(coaching, 'post', '/enquiries').send({ ...base, phone: '9876500001', nextFollowUpOn: plusDays(-1) }),
        400,
        'VALIDATION_ERROR',
      );
      // Only members who manage admissions can be counsellors.
      fails(
        await call(coaching, 'post', '/enquiries').send({
          ...base,
          phone: '9876500001',
          counsellorMemberId: teacher.memberId,
        }),
        400,
        'VALIDATION_ERROR',
      );

      const enquiry = await created(
        call(coaching, 'post', '/enquiries').send({
          ...base,
          phone: '9876500001',
          courseId: ids.course,
          counsellorMemberId: ids.counsellor,
          nextFollowUpOn: today,
          notes: 'Asked about the weekend batch.',
        }),
      );
      expect(enquiry).toMatchObject({
        status: 'NEW',
        source: 'WALK_IN',
        interestedIn: 'JEE Foundation',
        counsellorMemberId: ids.counsellor,
        nextFollowUpOn: today,
        version: 1,
      });
      expect(enquiry.counsellorName).toBeTruthy();
      ids.enquiry = enquiry.id;

      fails(
        await call(coaching, 'post', '/enquiries').send({ ...base, studentName: 'Twin', phone: '9876500001' }),
        409,
        'DUPLICATE_RESOURCE',
      );
      ids.second = (
        await created(
          call(coaching, 'post', '/enquiries').send({
            studentName: 'Hari Fictional',
            phone: '9876500002',
            source: 'WEBSITE',
            nextFollowUpOn: plusDays(3),
          }),
        )
      ).id;
    });

    it('lists with reminder and counsellor filters', async () => {
      const dueToday = ok(await call(coaching, 'get', '/enquiries?due=TODAY'));
      expect(dueToday.map((e) => e.id)).toEqual([ids.enquiry]);
      const upcoming = ok(await call(coaching, 'get', '/enquiries?due=UPCOMING'));
      expect(upcoming.map((e) => e.id)).toEqual([ids.second]);
      const byCounsellor = ok(await call(coaching, 'get', `/enquiries?counsellorMemberId=${ids.counsellor}`));
      expect(byCounsellor.map((e) => e.id)).toEqual([ids.enquiry]);
      const search = ok(await call(coaching, 'get', '/enquiries?search=hari'));
      expect(search.map((e) => e.id)).toEqual([ids.second]);
      fails(await call(coaching, 'get', '/enquiries?due=SOMEDAY'), 400, 'VALIDATION_ERROR');
    });

    it('logs follow-ups, closes as lost with a reason, and reopens', async () => {
      const contacted = await created(
        call(coaching, 'post', `/enquiries/${ids.enquiry}/follow-ups`).send({
          channel: 'CALL',
          note: 'Spoke to the parent; visiting on Saturday.',
          status: 'VISIT_SCHEDULED',
          nextFollowUpOn: plusDays(2),
        }),
      );
      expect(contacted).toMatchObject({ status: 'VISIT_SCHEDULED', nextFollowUpOn: plusDays(2), version: 2 });
      expect(contacted.followUps).toHaveLength(1);
      expect(contacted.followUps[0]).toMatchObject({ channel: 'CALL', statusAfter: 'VISIT_SCHEDULED' });

      fails(
        await call(coaching, 'post', `/enquiries/${ids.second}/follow-ups`).send({
          channel: 'CALL',
          note: 'Not interested.',
          status: 'LOST',
        }),
        400,
        'VALIDATION_ERROR',
      );
      const lost = await created(
        call(coaching, 'post', `/enquiries/${ids.second}/follow-ups`).send({
          channel: 'CALL',
          note: 'Not interested this year.',
          status: 'LOST',
          lostReason: 'Joined another institute',
        }),
      );
      expect(lost).toMatchObject({ status: 'LOST', lostReason: 'Joined another institute', nextFollowUpOn: null });
      // Details of a closed enquiry are not edited.
      fails(
        await call(coaching, 'patch', `/enquiries/${ids.second}`).send({ version: lost.version, notes: 'x' }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const reopened = await created(
        call(coaching, 'post', `/enquiries/${ids.second}/follow-ups`).send({
          channel: 'WHATSAPP',
          note: 'Parent called back.',
          status: 'FOLLOW_UP',
          nextFollowUpOn: plusDays(1),
        }),
      );
      expect(reopened).toMatchObject({ status: 'FOLLOW_UP', lostReason: null, nextFollowUpOn: plusDays(1) });
      expect(reopened.followUps.map((f) => f.statusAfter)).toEqual(['FOLLOW_UP', 'LOST']);
    });

    it('edits details with optimistic locking', async () => {
      const current = ok(await call(coaching, 'get', `/enquiries/${ids.enquiry}`));
      const edited = ok(
        await call(coaching, 'patch', `/enquiries/${ids.enquiry}`).send({
          version: current.version,
          email: 'parent.fictional@example.com',
          source: 'REFERRAL',
        }),
      );
      expect(edited).toMatchObject({ email: 'parent.fictional@example.com', source: 'REFERRAL' });
      fails(
        await call(coaching, 'patch', `/enquiries/${ids.enquiry}`).send({ version: current.version, notes: 'late' }),
        409,
        'STALE_RESOURCE',
      );
      // Phone moved onto another open enquiry's number is a duplicate.
      const second = ok(await call(coaching, 'get', `/enquiries/${ids.second}`));
      fails(
        await call(coaching, 'patch', `/enquiries/${ids.second}`).send({
          version: second.version,
          phone: '9876500001',
        }),
        409,
        'DUPLICATE_RESOURCE',
      );
    });

    it('converts into a pending admission request in one step', async () => {
      const current = ok(await call(coaching, 'get', `/enquiries/${ids.enquiry}`));
      fails(
        await call(coaching, 'post', `/enquiries/${ids.enquiry}/convert`).send({ version: current.version - 1 }),
        409,
        'STALE_RESOURCE',
      );
      const { enquiry, admission } = await created(
        call(coaching, 'post', `/enquiries/${ids.enquiry}/convert`).send({
          version: current.version,
          gender: 'FEMALE',
          batchId: ids.weekend,
        }),
      );
      expect(enquiry).toMatchObject({ status: 'CONVERTED', admissionRequestId: admission.id, nextFollowUpOn: null });
      expect(enquiry.followUps[0]).toMatchObject({ statusAfter: 'CONVERTED' });
      expect(admission).toMatchObject({
        status: 'PENDING',
        source: 'MANUAL',
        fullName: 'Gauri Fictional',
        guardianPhone: '9876500001',
        courseId: ids.course,
        batchId: ids.weekend,
      });
      const pending = ok(await call(coaching, 'get', '/admissions?status=PENDING'));
      expect(pending.map((a) => a.id)).toContain(admission.id);

      // Converted is final.
      fails(
        await call(coaching, 'post', `/enquiries/${ids.enquiry}/convert`).send({ version: enquiry.version }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(
        await call(coaching, 'post', `/enquiries/${ids.enquiry}/follow-ups`).send({
          channel: 'CALL',
          note: 'again',
          status: 'CONTACTED',
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(
        await call(coaching, 'delete', `/enquiries/${ids.enquiry}`).send({ version: enquiry.version }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    });

    it('feeds the admissions dashboard block and guards access', async () => {
      const blocks = ok(await call(coaching, 'get', '/dashboard')).blocks;
      expect(blocks.admissions.enquiries).toMatchObject({ open: 1, dueToday: 0, overdue: 0 });

      fails(await call(teacher, 'get', '/enquiries'), 403);
      fails(await call(other, 'get', `/enquiries/${ids.second}`), 404);
      expect(ok(await call(other, 'get', '/enquiries'))).toEqual([]);
      fails(
        await call(other, 'post', `/enquiries/${ids.second}/follow-ups`).send({
          channel: 'CALL',
          note: 'cross-tenant',
          status: 'CONTACTED',
        }),
        404,
      );

      const second = ok(await call(coaching, 'get', `/enquiries/${ids.second}`));
      ok(await call(coaching, 'delete', `/enquiries/${ids.second}`).send({ version: second.version }));
      fails(await call(coaching, 'get', `/enquiries/${ids.second}`), 404);
    });
  });

  describe(`departments and designations (${mode})`, () => {
    it('keeps unique catalogues and assigns them on teachers', async () => {
      const science = await created(
        call(coaching, 'post', '/teachers/departments').send({ name: 'Science', description: 'Physics and chemistry' }),
      );
      fails(await call(coaching, 'post', '/teachers/departments').send({ name: 'science' }), 409, 'DUPLICATE_RESOURCE');
      const maths = await created(call(coaching, 'post', '/teachers/departments').send({ name: 'Mathematics' }));
      const hod = await created(
        call(coaching, 'post', '/teachers/designations').send({ name: 'Head of Science', departmentId: science.id }),
      );
      const senior = await created(call(coaching, 'post', '/teachers/designations').send({ name: 'Senior Faculty' }));
      expect(hod).toMatchObject({ departmentName: 'Science', teacherCount: 0 });

      // A department-bound designation cannot be combined with another department.
      fails(
        await call(coaching, 'patch', `/teachers/${teacher.id}`).send({
          version: 1,
          departmentId: maths.id,
          designationId: hod.id,
        }),
        400,
        'VALIDATION_ERROR',
      );
      const assigned = ok(
        await call(coaching, 'patch', `/teachers/${teacher.id}`).send({
          version: 1,
          departmentId: science.id,
          designationId: hod.id,
        }),
      );
      expect(assigned).toMatchObject({ departmentName: 'Science', designationName: 'Head of Science' });

      const email = `enq-t2-${randomUUID().slice(0, 8)}@example.com`;
      const newcomer = await created(
        call(coaching, 'post', '/teachers').send({
          fullName: 'Fictional Maths Teacher',
          email,
          departmentId: maths.id,
          designationId: senior.id,
        }),
      );
      expect(newcomer).toMatchObject({ departmentName: 'Mathematics', designationName: 'Senior Faculty' });
      fails(
        await call(coaching, 'post', '/teachers').send({
          fullName: 'Fictional Nobody',
          email: `enq-t3-${randomUUID().slice(0, 8)}@example.com`,
          departmentId: randomUUID(),
        }),
        400,
        'VALIDATION_ERROR',
      );

      const inScience = ok(await call(coaching, 'get', `/teachers?departmentId=${science.id}`));
      expect(inScience.map((t) => t.id)).toEqual([teacher.id]);
      const departments = ok(await call(coaching, 'get', '/teachers/departments'));
      expect(departments.find((d) => d.id === science.id).teacherCount).toBe(1);

      // In use: not removed.
      fails(
        await call(coaching, 'delete', `/teachers/departments/${science.id}`).send({ version: 1 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(
        await call(coaching, 'delete', `/teachers/designations/${senior.id}`).send({ version: 1 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const renamed = ok(
        await call(coaching, 'patch', `/teachers/departments/${maths.id}`).send({ version: 1, name: 'Maths' }),
      );
      expect(renamed).toMatchObject({ name: 'Maths', version: 2 });
      ok(await call(coaching, 'patch', `/teachers/${newcomer.id}`).send({ version: 1, designationId: null }));
      ok(await call(coaching, 'delete', `/teachers/designations/${senior.id}`).send({ version: 1 }));

      fails(await call(teacher, 'get', '/teachers/departments'), 403);
      expect(ok(await call(other, 'get', '/teachers/departments'))).toEqual([]);
      fails(
        await call(other, 'patch', `/teachers/departments/${science.id}`).send({ version: 1, name: 'Hijack' }),
        404,
      );
    });
  });

  describe(`multi-batch enrollment (${mode})`, () => {
    it('enrolls a student in an extra batch', async () => {
      fails(
        await call(coaching, 'post', `/students/${ids.s1}/batches`).send({ batchId: ids.morning }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(coaching, 'post', `/students/${ids.s1}/batches`).send({
          batchId: ids.weekend,
          enrolledOn: plusDays(1),
        }),
        400,
        'VALIDATION_ERROR',
      );
      const enrollment = await created(
        call(coaching, 'post', `/students/${ids.s1}/batches`).send({ batchId: ids.weekend }),
      );
      expect(enrollment).toMatchObject({ batchName: 'Weekend', enrolledOn: today, endedOn: null, version: 1 });
      ids.enrollment = enrollment.id;
      fails(
        await call(coaching, 'post', `/students/${ids.s1}/batches`).send({ batchId: ids.weekend }),
        409,
        'DUPLICATE_RESOURCE',
      );

      const weekend = ok(await call(coaching, 'get', `/students?batchId=${ids.weekend}&sortBy=fullName&sortOrder=asc`));
      expect(weekend.map((s) => s.id)).toEqual([ids.s1, ids.s2]);
      const detail = ok(await call(coaching, 'get', `/students/${ids.s1}`));
      expect(detail.batchEnrollments.map((e) => e.batchId)).toEqual([ids.weekend]);

      // The Weekend teacher now sees the extra-batch student.
      ok(await call(teacher, 'get', `/students/${ids.s1}`));
      expect(
        ok(await call(teacher, 'get', '/students'))
          .map((s) => s.id)
          .sort(),
      ).toEqual([ids.s1, ids.s2].sort());
      fails(await call(teacher, 'post', `/students/${ids.s2}/batches`).send({ batchId: ids.morning }), 403);
      fails(await call(other, 'post', `/students/${ids.s1}/batches`).send({ batchId: ids.weekend }), 404);
    });
  });

  describe(`configurable attendance (${mode})`, () => {
    const entries = (status = 'PRESENT') => [
      { studentId: ids.s1, status },
      { studentId: ids.s2, status: 'ABSENT' },
    ];

    it('marks daily attendance per batch, so a student can be marked in each of their batches', async () => {
      expect(ok(await call(coaching, 'get', '/attendance/settings'))).toMatchObject({ mode: 'DAILY', version: 1 });
      const weekend = ok(
        await call(coaching, 'post', '/attendance').send({ date: today, batchId: ids.weekend, entries: entries() }),
      );
      expect(weekend).toMatchObject({ created: 2, present: 1, absent: 1, subjectId: null });
      ok(
        await call(coaching, 'post', '/attendance').send({
          date: today,
          batchId: ids.morning,
          entries: [{ studentId: ids.s1, status: 'LATE' }],
        }),
      );
      const history = ok(await call(coaching, 'get', `/attendance/students/${ids.s1}?from=${today}&to=${today}`));
      expect(history.map((h) => h.status).sort()).toEqual(['LATE', 'PRESENT']);

      const roster = ok(await call(coaching, 'get', `/attendance/roster?date=${today}&batchId=${ids.weekend}`));
      expect(roster.mode).toBe('DAILY');
      expect(roster.students.find((s) => s.studentId === ids.s1).status).toBe('PRESENT');

      fails(
        await call(coaching, 'post', '/attendance').send({
          date: today,
          batchId: ids.weekend,
          subjectId: ids.physics,
          entries: entries(),
        }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('switches to subject-wise attendance with locking and permission checks', async () => {
      fails(await call(teacher, 'put', '/attendance/settings').send({ mode: 'SUBJECT', version: 1 }), 403);
      const saved = ok(await call(coaching, 'put', '/attendance/settings').send({ mode: 'SUBJECT', version: 1 }));
      expect(saved).toMatchObject({ mode: 'SUBJECT', version: 2 });
      fails(
        await call(coaching, 'put', '/attendance/settings').send({ mode: 'DAILY', version: 1 }),
        409,
        'STALE_RESOURCE',
      );
      expect(ok(await call(teacher, 'get', '/attendance/settings')).mode).toBe('SUBJECT');
      expect(ok(await call(other, 'get', '/attendance/settings')).mode).toBe('DAILY');
    });

    it('takes subject-wise marks only from the teachers of that subject', async () => {
      const mine = ok(await call(teacher, 'get', `/attendance/subjects?batchId=${ids.weekend}`));
      expect(mine.map((s) => s.name)).toEqual(['Physics']);
      const all = ok(await call(coaching, 'get', `/attendance/subjects?batchId=${ids.weekend}`));
      expect(all.map((s) => s.name)).toEqual(['Chemistry', 'Physics']);
      fails(await call(teacher, 'get', `/attendance/subjects?batchId=${ids.morning}`), 403);

      fails(
        await call(teacher, 'post', '/attendance').send({ date: today, batchId: ids.weekend, entries: entries() }),
        400,
        'VALIDATION_ERROR',
      );
      fails(
        await call(teacher, 'post', '/attendance').send({
          date: today,
          batchId: ids.weekend,
          subjectId: ids.chemistry,
          entries: entries(),
        }),
        403,
        'OUT_OF_SCOPE',
      );
      const marked = ok(
        await call(teacher, 'post', '/attendance').send({
          date: today,
          batchId: ids.weekend,
          subjectId: ids.physics,
          entries: entries('LATE'),
        }),
      );
      expect(marked).toMatchObject({ created: 2, late: 1, absent: 1, subjectId: ids.physics });

      const physics = ok(
        await call(teacher, 'get', `/attendance/roster?date=${today}&batchId=${ids.weekend}&subjectId=${ids.physics}`),
      );
      expect(physics.subject).toMatchObject({ id: ids.physics, name: 'Physics' });
      expect(physics.students.find((s) => s.studentId === ids.s1).status).toBe('LATE');
      ids.physicsMark = physics.students.find((s) => s.studentId === ids.s2).attendanceId;
      const chemistry = ok(
        await call(
          coaching,
          'get',
          `/attendance/roster?date=${today}&batchId=${ids.weekend}&subjectId=${ids.chemistry}`,
        ),
      );
      expect(chemistry.students.every((s) => s.status === null)).toBe(true);

      const report = ok(
        await call(
          coaching,
          'get',
          `/attendance/report?month=${today.slice(0, 7)}&batchId=${ids.weekend}&subjectId=${ids.physics}`,
        ),
      );
      expect(report.students.find((s) => s.studentId === ids.s1)).toMatchObject({ late: 1, markedDays: 1 });

      // A correction on a subject mark is scoped by the class the mark was taken in.
      await created(
        call(teacher, 'post', '/attendance/corrections').send({
          attendanceId: ids.physicsMark,
          requestedStatus: 'PRESENT',
          reason: 'Arrived after roll call.',
        }),
      );
    });

    it('drops an ended enrollment from rosters and the teacher’s scope', async () => {
      fails(
        await call(coaching, 'post', `/students/${ids.s1}/batches/${ids.enrollment}/end`).send({
          version: 1,
          endedOn: plusDays(-1),
        }),
        400,
        'VALIDATION_ERROR',
      );
      const ended = ok(
        await call(coaching, 'post', `/students/${ids.s1}/batches/${ids.enrollment}/end`).send({ version: 1 }),
      );
      expect(ended).toMatchObject({ endedOn: today, version: 2 });
      fails(
        await call(coaching, 'post', `/students/${ids.s1}/batches/${ids.enrollment}/end`).send({ version: 2 }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      const roster = ok(
        await call(coaching, 'get', `/attendance/roster?date=${today}&batchId=${ids.weekend}&subjectId=${ids.physics}`),
      );
      expect(roster.students.map((s) => s.studentId)).toEqual([ids.s2]);
      fails(await call(teacher, 'get', `/students/${ids.s1}`), 404);
      // Earlier marks stay in the student's history.
      const history = ok(await call(coaching, 'get', `/attendance/students/${ids.s1}?from=${today}&to=${today}`));
      expect(history).toHaveLength(3);
    });
  });
};
