import { randomUUID } from 'node:crypto';
import zlib from 'node:zlib';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { todayInIndia } from '../../src/shared/utils/date.util.js';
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
 * Phase 8 (documents): certificates through draft -> approval -> issue (and reject / recall / cancel),
 * permissions, numbering from the document settings, the frozen snapshot and database guards, the
 * transfer certificate's dues check and student status change, history, PDFs (certificates, marksheets
 * with their own numbers), the public check by verification code, and isolation between institutes.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineDocumentsSuite = ({ mode }) => {
  let operatorToken;
  let school;
  let other;
  let coaching;
  let clerk; // teacher with documents:issue only
  let plainTeacher; // teacher without document rights
  const ids = {};
  const year = todayInIndia().slice(0, 4);

  const provision = (planId, label, url, type = 'SCHOOL') =>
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
  const asDb = (client, fn) =>
    withRoutedInstituteTransaction({ instituteId: client.instituteId, actor: 'test:documents' }, fn);
  const sql = (client, text, params) => asDb(client, () => queryOne(text, params));
  const sqlError = async (client, text, params) => {
    try {
      await sql(client, text, params);
    } catch (err) {
      return err;
    }
    throw new Error('expected the statement to fail');
  };

  /** Text drawn in a PDF (content streams are deflated). */
  const pdfText = (buf) => {
    const raw = buf.toString('latin1');
    let out = '';
    const re = /stream\r?\n/g;
    let m;
    while ((m = re.exec(raw))) {
      const start = m.index + m[0].length;
      const end = raw.indexOf('endstream', start);
      try {
        out += zlib.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
      } catch {
        // images and other streams
      }
    }
    return out;
  };
  const getPdf = async (client, path) => {
    const res = await call(client, 'get', path)
      .buffer(true)
      .parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status, res.status !== 200 ? res.body.toString() : '').toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    return { res, text: pdfText(res.body) };
  };
  const doc = async (client, id) => ok(await call(client, 'get', `/documents/${id}`));

  const tcDetails = {
    dateOfLeaving: '2026-11-30',
    reasonForLeaving: 'Family moving to another city',
    lastExamResult: 'Class 6 annual - passed',
    promotionStatus: 'QUALIFIED',
  };

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    school = await provision(plans.GROWTH.id, 'dca', env.DEDICATED_MIGRATION_DATABASE_URL);
    other = await provision(plans.GROWTH.id, 'dcb', env.DEDICATED_MIGRATION_DATABASE_URL_2);
    coaching = await provision(plans.GROWTH.id, 'dcc', env.DEDICATED_MIGRATION_DATABASE_URL_3, 'COACHING');

    ids.class6 = (await created(call(school, 'post', '/academics/standards').send({ name: 'Class 6' }))).id;
    ids.sixA = (
      await created(call(school, 'post', '/academics/sections').send({ standardId: ids.class6, name: 'A' }))
    ).id;
    ids.maths = (
      await created(call(school, 'post', '/academics/subjects').send({ name: 'Maths', standardId: ids.class6 }))
    ).id;
    const addStudent = async (fullName, gender) =>
      (
        await created(
          call(school, 'post', '/students').send({
            fullName,
            gender,
            standardId: ids.class6,
            sectionId: ids.sixA,
            dateOfBirth: '2014-03-15',
            admissionDate: '2020-04-01',
            phone: '9876501234',
          }),
        )
      ).id;
    ids.asha = await addStudent('Asha Fictional', 'FEMALE');
    ids.bilal = await addStudent('Bilal Fictional', 'MALE');
    ids.chitra = await addStudent('Chitra Fictional', 'FEMALE');

    const addTeacher = async (key, permissions) => {
      const email = `dc-${key}-${randomUUID().slice(0, 8)}@example.com`;
      await created(call(school, 'post', '/teachers').send({ fullName: `Fictional ${key}`, email, permissions }));
      return { instituteId: school.instituteId, token: await tenantLogin(email) };
    };
    clerk = await addTeacher('clerk', ['documents:issue']);
    plainTeacher = await addTeacher('plain', ['academic:view_assigned_classes']);
  });

  afterAll(disconnectDatabase);

  describe(`access and validation (${mode})`, () => {
    it('lists the certificate types of the institute type', async () => {
      expect(ok(await call(school, 'get', '/documents/types')).map((t) => t.code)).toEqual([
        'TRANSFER_CERTIFICATE',
        'BONAFIDE_CERTIFICATE',
        'CHARACTER_CERTIFICATE',
      ]);
      expect(ok(await call(coaching, 'get', '/documents/types')).map((t) => t.code)).toEqual([
        'COURSE_COMPLETION_CERTIFICATE',
      ]);
    });

    it('needs a documents permission; requesters cannot approve', async () => {
      fails(await call(plainTeacher, 'get', '/documents'), 403, 'FORBIDDEN');
      fails(
        await call(plainTeacher, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: ids.asha,
          details: { purpose: 'Bank account' },
        }),
        403,
      );
      const draft = await created(
        call(clerk, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: ids.asha,
          details: { purpose: 'Opening a bank account' },
          submit: true,
        }),
      );
      expect(draft).toMatchObject({ status: 'PENDING_APPROVAL', documentNumber: null, studentName: 'Asha Fictional' });
      expect(draft.actions).toMatchObject({ recall: true, approve: false, cancel: false });
      fails(await call(clerk, 'post', `/documents/${draft.id}/approve`).send({ version: draft.version }), 403);
      fails(
        await call(clerk, 'post', `/documents/${draft.id}/cancel`).send({ version: draft.version, reason: 'No' }),
        403,
      );
      ids.clerkBonafide = draft.id;
    });

    it('checks the details of each certificate type', async () => {
      const bad = fails(
        await call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: { dateOfLeaving: '2026-02-30', promotionStatus: 'MAYBE' },
        }),
        400,
        'VALIDATION_ERROR',
      );
      const fields = bad.error.details.map((d) => d.field);
      expect(fields).toEqual(
        expect.arrayContaining(['details.dateOfLeaving', 'details.reasonForLeaving', 'details.promotionStatus']),
      );
      fails(
        await call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: { ...tcDetails, dateOfLeaving: '2001-01-01' },
        }),
        400,
      );
      // A coaching institute has no transfer certificates; another institute's student is not found.
      fails(
        await call(coaching, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: tcDetails,
        }),
        400,
      );
      fails(
        await call(other, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: ids.bilal,
          details: { purpose: 'Bank account' },
        }),
        404,
        'NOT_FOUND',
      );
    });
  });

  describe(`approval workflow (${mode})`, () => {
    it('rejects with a note, edits back to draft, then issues with the next number', async () => {
      let tc = await created(
        call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: { ...tcDetails, conduct: 'Good' },
        }),
      );
      expect(tc).toMatchObject({ status: 'DRAFT', version: 1 });
      ids.tc = tc.id;

      // Draft preview prints with a banner and no number.
      const preview = await getPdf(school, `/documents/${tc.id}/pdf`);
      expect(preview.text).toContain('DRAFT - NOT VALID UNTIL ISSUED');
      expect(preview.text).toContain('Bilal Fictional');
      expect(preview.text).toContain('Fifteenth March Two Thousand Fourteen');

      tc = ok(await call(school, 'post', `/documents/${tc.id}/submit`).send({ version: tc.version }));
      expect(tc.status).toBe('PENDING_APPROVAL');
      // Waiting for approval: no edits until recalled.
      fails(
        await call(school, 'put', `/documents/${tc.id}`).send({ version: tc.version, details: tcDetails }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      fails(await call(school, 'post', `/documents/${tc.id}/reject`).send({ version: tc.version }), 400);
      tc = ok(
        await call(school, 'post', `/documents/${tc.id}/reject`).send({
          version: tc.version,
          note: 'Add the last examination taken',
        }),
      );
      expect(tc).toMatchObject({ status: 'REJECTED', decisionNote: 'Add the last examination taken' });
      fails(
        await call(school, 'post', `/documents/${tc.id}/approve`).send({ version: tc.version }),
        409,
        'INVALID_STATE_TRANSITION',
      );

      tc = ok(
        await call(school, 'put', `/documents/${tc.id}`).send({
          version: tc.version,
          details: { ...tcDetails, lastExamResult: 'Class 6 half-yearly - passed', remarks: 'Fictional remark' },
        }),
      );
      expect(tc.status).toBe('DRAFT');
      // Stale versions are refused.
      fails(await call(school, 'post', `/documents/${tc.id}/submit`).send({ version: 1 }), 409, 'STALE_RESOURCE');
      tc = ok(await call(school, 'post', `/documents/${tc.id}/submit`).send({ version: tc.version }));
      tc = ok(await call(school, 'post', `/documents/${tc.id}/approve`).send({ version: tc.version, note: 'Checked' }));
      expect(tc).toMatchObject({ status: 'ISSUED', documentNumber: `TC/${year}/0001` });
      expect(tc.verificationCode).toMatch(/^[A-Z2-9]{12}$/);
      expect(tc.actions).toMatchObject({ edit: false, approve: false, cancel: true });
      expect(tc.history.map((e) => e.action)).toEqual([
        'CREATED',
        'SUBMITTED',
        'REJECTED',
        'UPDATED',
        'SUBMITTED',
        'ISSUED',
      ]);
      expect(tc.history[5]).toMatchObject({ fromStatus: 'PENDING_APPROVAL', toStatus: 'ISSUED', note: 'Checked' });
      ids.tcCode = tc.verificationCode;

      // The student left with the certificate.
      const student = ok(await call(school, 'get', `/students/${ids.bilal}`));
      expect(student.status).toBe('TRANSFERRED');
      expect(student.statusReason).toBe(`Transfer certificate TC/${year}/0001`);

      // One live transfer certificate per student.
      fails(
        await call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: tcDetails,
        }),
        409,
        'DUPLICATE_RESOURCE',
      );
    });

    it('prints the issued certificate from its snapshot and records each print', async () => {
      const { text } = await getPdf(school, `/documents/${ids.tc}/pdf`);
      expect(text).toContain(`No. TC/${year}/0001`);
      expect(text).toContain('Family moving to another city');
      expect(text).toContain('Class 6 half-yearly - passed');
      expect(text).toContain(ids.tcCode);
      expect(text).not.toContain('DRAFT');
      // Later changes to the student do not change the issued certificate.
      await sql(school, `UPDATE edu.students SET full_name = 'Renamed Fictional' WHERE id = $1`, [ids.bilal]);
      expect((await getPdf(school, `/documents/${ids.tc}/pdf`)).text).toContain('Bilal Fictional');
      const history = (await doc(school, ids.tc)).history.map((e) => e.action);
      expect(history.filter((a) => a === 'DOWNLOADED')).toHaveLength(2);
    });

    it('the database keeps issued documents frozen and history append-only', async () => {
      const frozen = await sqlError(school, `UPDATE edu.issued_documents SET details = '{}'::jsonb WHERE id = $1`, [
        ids.tc,
      ]);
      expect(frozen.code).toBe('IMMUTABLE_RECORD');
      const renumber = await sqlError(school, `UPDATE edu.issued_documents SET document_number = 'X/1' WHERE id = $1`, [
        ids.tc,
      ]);
      expect(renumber.code).toBe('IMMUTABLE_RECORD');
      const back = await sqlError(school, `UPDATE edu.issued_documents SET status = 'DRAFT' WHERE id = $1`, [ids.tc]);
      expect(back.code).toBe('IMMUTABLE_RECORD');
      const del = await sqlError(school, `DELETE FROM edu.issued_documents WHERE id = $1`, [ids.tc]);
      expect(['FORBIDDEN', 'IMMUTABLE_RECORD']).toContain(del.code);
      const evDel = await sqlError(school, `DELETE FROM edu.document_events WHERE document_id = $1`, [ids.tc]);
      expect(evDel.code).toBe('FORBIDDEN');
      const evUpd = await sqlError(school, `UPDATE edu.document_events SET note = 'x' WHERE document_id = $1`, [
        ids.tc,
      ]);
      expect(evUpd.code).toBe('FORBIDDEN');
    });

    it('numbers each type with its own settings and series', async () => {
      ok(
        await call(school, 'put', '/institution/documents/BONAFIDE_CERTIFICATE').send({
          numberPrefix: 'BON',
          numberPadding: 3,
          includeYear: false,
          resetYearly: false,
          templateKey: 'modern',
          showLogo: true,
          footerText: 'Fictional footer line',
          signaturePosition: 'LEFT',
        }),
      );
      // Approve the clerk's request; then a direct issue from draft by the owner.
      let first = await doc(school, ids.clerkBonafide);
      first = ok(await call(school, 'post', `/documents/${first.id}/approve`).send({ version: first.version }));
      expect(first.documentNumber).toBe('BON/001');
      let second = await created(
        call(school, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: ids.chitra,
          details: { purpose: 'Scholarship application' },
        }),
      );
      second = ok(await call(school, 'post', `/documents/${second.id}/approve`).send({ version: second.version }));
      expect(second.documentNumber).toBe('BON/002');
      expect(second.history.map((e) => e.action)).toEqual(['CREATED', 'ISSUED']);
      const { text } = await getPdf(school, `/documents/${second.id}/pdf`);
      expect(text).toContain('BONAFIDE CERTIFICATE');
      expect(text).toContain('Fictional footer line');
      expect(text).toContain('Scholarship');
      // The bonafide student is still studying; a transferred student gets none.
      fails(
        await call(school, 'post', '/documents').send({
          documentType: 'BONAFIDE_CERTIFICATE',
          studentId: ids.bilal,
          details: { purpose: 'Bank account' },
        }),
        409,
      );
      // Character certificates are fine for students who left.
      const cc = await created(
        call(school, 'post', '/documents').send({
          documentType: 'CHARACTER_CERTIFICATE',
          studentId: ids.bilal,
          details: { conduct: 'Very good' },
        }),
      );
      expect(
        ok(await call(school, 'post', `/documents/${cc.id}/approve`).send({ version: cc.version })).documentNumber,
      ).toBe(`CC/${year}/0001`);
    });

    it('refuses a transfer certificate while fees are unpaid, unless the dues are noted', async () => {
      await sql(
        school,
        `INSERT INTO edu.invoices (institute_id, invoice_number, student_id, description, due_date, gross_paise)
         VALUES ($1, $2, $3, 'Fictional tuition', CURRENT_DATE, 150000) RETURNING id`,
        [school.instituteId, `INV-DC-${randomUUID().slice(0, 6)}`, ids.chitra],
      );
      let tc = await created(
        call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.chitra,
          details: tcDetails,
        }),
      );
      const refused = fails(
        await call(school, 'post', `/documents/${tc.id}/approve`).send({ version: tc.version }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      expect(refused.error.details.outstandingPaise).toBe(150000);
      expect((await doc(school, tc.id)).status).toBe('DRAFT');
      tc = ok(
        await call(school, 'put', `/documents/${tc.id}`).send({
          version: tc.version,
          details: { ...tcDetails, duesNote: 'Rs. 1500 to be settled by the guardian' },
        }),
      );
      tc = ok(await call(school, 'post', `/documents/${tc.id}/approve`).send({ version: tc.version }));
      expect(tc.documentNumber).toBe(`TC/${year}/0002`);
      expect(tc.snapshot.dues).toEqual({ cleared: false, outstandingPaise: 150000 });
      expect((await getPdf(school, `/documents/${tc.id}/pdf`)).text).toContain(
        'Rs. 1500 to be settled by the guardian',
      );
      ids.tc2 = tc.id;
    });

    it('cancels with a reason; the number is not reused and the check shows it cancelled', async () => {
      const publicApi = () => request(app);
      const schoolCode = (await sql(school, `SELECT code FROM edu.institutes WHERE id = $1`, [school.instituteId]))
        .code;
      const valid = ok(await publicApi().get(`/api/v1/public/documents/verify/${schoolCode}/${ids.tcCode}`));
      expect(valid).toMatchObject({
        valid: true,
        status: 'ISSUED',
        documentNumber: `TC/${year}/0001`,
        studentName: 'Bilal Fictional',
        documentName: 'Transfer certificate',
      });
      expect(valid.snapshot).toBeUndefined();

      let tc = await doc(school, ids.tc);
      fails(await call(school, 'post', `/documents/${tc.id}/cancel`).send({ version: tc.version }), 400);
      tc = ok(
        await call(school, 'post', `/documents/${tc.id}/cancel`).send({
          version: tc.version,
          reason: 'Issued with a wrong date of leaving',
        }),
      );
      expect(tc).toMatchObject({ status: 'CANCELLED', documentNumber: `TC/${year}/0001` });
      fails(
        await call(school, 'post', `/documents/${tc.id}/cancel`).send({ version: tc.version, reason: 'Again' }),
        409,
      );
      expect((await getPdf(school, `/documents/${tc.id}/pdf`)).text).toContain(
        'CANCELLED: Issued with a wrong date of leaving',
      );
      const cancelled = ok(await publicApi().get(`/api/v1/public/documents/verify/${schoolCode}/${ids.tcCode}`));
      expect(cancelled).toMatchObject({ valid: false, status: 'CANCELLED' });
      fails(await publicApi().get(`/api/v1/public/documents/verify/${schoolCode}/ABCDEFGHJKLM`), 404);
      const otherCode = (await sql(other, `SELECT code FROM edu.institutes WHERE id = $1`, [other.instituteId])).code;
      fails(await publicApi().get(`/api/v1/public/documents/verify/${otherCode}/${ids.tcCode}`), 404);

      // A new transfer certificate may follow a cancelled one, with a new number.
      let again = await created(
        call(school, 'post', '/documents').send({
          documentType: 'TRANSFER_CERTIFICATE',
          studentId: ids.bilal,
          details: { ...tcDetails, dateOfLeaving: '2026-12-01' },
        }),
      );
      again = ok(await call(school, 'post', `/documents/${again.id}/approve`).send({ version: again.version }));
      expect(again.documentNumber).toBe(`TC/${year}/0003`);
    });

    it('lists with filters and counts, and keeps other institutes out', async () => {
      const issued = ok(await call(school, 'get', '/documents').query({ status: 'ISSUED' }));
      expect(issued.every((d) => d.status === 'ISSUED')).toBe(true);
      expect(issued[0].snapshot).toBeUndefined();
      const tcs = ok(await call(school, 'get', '/documents').query({ documentType: 'TRANSFER_CERTIFICATE' }));
      expect(tcs).toHaveLength(3);
      const search = ok(await call(school, 'get', '/documents').query({ search: 'BON/00' }));
      expect(search.map((d) => d.documentNumber).sort()).toEqual(['BON/001', 'BON/002']);
      const counts = ok(await call(school, 'get', '/documents/counts'));
      expect(counts).toMatchObject({ ISSUED: 5, CANCELLED: 1 });

      fails(await call(other, 'get', `/documents/${ids.tc}`), 404, 'NOT_FOUND');
      fails(await call(other, 'get', `/documents/${ids.tc}/pdf`), 404);
      fails(await call(other, 'post', `/documents/${ids.tc2}/cancel`).send({ version: 1, reason: 'Steal' }), 404);
      expect(ok(await call(other, 'get', '/documents'))).toEqual([]);
    });
  });

  describe(`course completion and marksheets (${mode})`, () => {
    it('issues a course completion certificate in a coaching institute', async () => {
      const course = await created(call(coaching, 'post', '/academics/courses').send({ name: 'Fictional Foundation' }));
      const student = await created(
        call(coaching, 'post', '/students').send({
          fullName: 'Dev Fictional',
          courseId: course.id,
          phone: '9876501235',
        }),
      );
      let cert = await created(
        call(coaching, 'post', '/documents').send({
          documentType: 'COURSE_COMPLETION_CERTIFICATE',
          studentId: student.id,
          details: { completedOn: '2026-11-30', performance: 'Grade A' },
        }),
      );
      expect(cert.details.courseName).toBe('Fictional Foundation');
      cert = ok(await call(coaching, 'post', `/documents/${cert.id}/approve`).send({ version: cert.version }));
      expect(cert.documentNumber).toBe(`CERT/${year}/0001`);
      const { text } = await getPdf(coaching, `/documents/${cert.id}/pdf`);
      expect(text).toContain('COURSE COMPLETION CERTIFICATE');
      expect(text).toContain('Performance: Grade A.');
    });

    it('prints marksheets of a published exam and numbers each result once', async () => {
      const exam = await created(
        call(school, 'post', '/exams').send({
          name: 'Fictional term',
          examType: 'TERM',
          standardId: ids.class6,
          startsOn: '2026-09-01',
          endsOn: '2026-09-05',
        }),
      );
      const paper = await created(
        call(school, 'post', `/exams/${exam.id}/papers`).send({ subjectId: ids.maths, maxMarks: 100, passMarks: 33 }),
      );
      fails(await call(school, 'get', `/documents/marksheets/${exam.id}`), 409);
      let current = ok(
        await call(school, 'post', `/exams/${exam.id}/status`).send({ status: 'MARKS_ENTRY', version: exam.version }),
      );
      // Active students of the class: Asha (Bilal transferred; Chitra transferred with her TC).
      const sheet = ok(
        await call(school, 'get', `/exams/${exam.id}/papers/${paper.id}/marks`).query({ sectionId: ids.sixA }),
      );
      const entries = sheet.students.map((s, i) => ({ studentId: s.studentId, marks: 70 + i }));
      ok(
        await call(school, 'put', `/exams/${exam.id}/papers/${paper.id}/marks`).send({
          sectionId: ids.sixA,
          entries,
        }),
      );
      current = ok(await call(school, 'get', `/exams/${exam.id}`));
      current = ok(
        await call(school, 'post', `/exams/${exam.id}/status`).send({ status: 'REVIEW', version: current.version }),
      );
      ok(await call(school, 'post', `/exams/${exam.id}/publish`).send({ version: current.version }));

      fails(await call(plainTeacher, 'get', `/documents/marksheets/${exam.id}`), 403);
      const all = await getPdf(school, `/documents/marksheets/${exam.id}`);
      expect(all.text).toContain('MARKSHEET');
      expect(all.text).toContain('Fictional term');
      expect(all.text).toContain(`No. MS/${year}/0001`);
      const count = async () =>
        (
          await sql(school, `SELECT count(*)::int AS n FROM edu.marksheet_numbers WHERE institute_id = $1`, [
            school.instituteId,
          ])
        ).n;
      expect(await count()).toBe(entries.length);
      // Printing again reuses the numbers.
      const firstStudent = entries[0].studentId;
      const one = await getPdf(school, `/documents/marksheets/${exam.id}?studentId=${firstStudent}`);
      expect(one.res.headers['content-disposition']).toMatch(/marksheet-/);
      expect(await count()).toBe(entries.length);
      fails(await call(other, 'get', `/documents/marksheets/${exam.id}`), 404);
    });
  });
};
