import { randomInt, randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../../app.js';
import { env } from '../../src/config/env.js';
import { runMigrations } from '../../src/database/migrator.js';
import { disconnectDatabase } from '../../src/database/pool.js';
import { queryOne } from '../../src/database/query.js';
import { withRoutedInstituteTransaction } from '../../src/database/transaction.js';
import { signCheckoutForTest, signWebhookForTest } from '../../src/integrations/payment/razorpay.integration.js';
import { runSeed } from '../../src/scripts/seed.js';
import { makePdf, makePng, makeXlsx } from '../helpers/files.js';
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
 * Phase 3 completion: student photos/documents, bulk import, ID cards and online fee payments.
 * Run once per database mode with the same assertions (SHARED and DEDICATED).
 */
export const defineStudentFilesAndOnlineFeesSuite = ({ mode }) => {
  let operatorToken;
  let schoolA;
  let schoolB;
  let teacher;
  const ids = {};

  const provision = (planId, label, url) =>
    mode === 'DEDICATED'
      ? provisionDedicatedInstitute(operatorToken, planId, label, url)
      : provisionInstitute(operatorToken, planId, label);

  const ok = (res, status = 200) => {
    expect(res.status, JSON.stringify(res.body?.error ?? res.body)).toBe(status);
    return res.body.data;
  };
  const errorCode = (res) => res.body?.error?.code;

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

  const waitForImport = async (client, jobId) => {
    for (let i = 0; i < 60; i += 1) {
      const job = ok(await call(client, 'get', `/students/imports/${jobId}`));
      if (job.status === 'COMPLETED' || job.status === 'FAILED') return job;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('import did not finish');
  };

  const sendWebhook = (payload, eventId = `evt_${randomUUID().replace(/-/g, '')}`) => {
    const raw = JSON.stringify(payload);
    return request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookForTest(raw))
      .set('X-Razorpay-Event-Id', eventId)
      .send(raw);
  };
  const captured = (orderId, amount, paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 14)}`) => ({
    event: 'payment.captured',
    payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, currency: 'INR' } } },
  });

  const newInvoice = async (client, studentId, grossPaise) =>
    ok(
      await call(client, 'post', '/fees/invoices').send({
        studentId,
        description: 'Fictional activity fee',
        dueDate: '2026-12-31',
        grossPaise,
      }),
      201,
    );

  beforeAll(async () => {
    await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
    await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
    operatorToken = await operatorLogin();
    const plans = Object.fromEntries(
      (await asOperator(operatorToken, 'get', '/subscriptions/plans')).body.data.map((p) => [p.code, p]),
    );
    schoolA = await provision(plans.GROWTH.id, 'filesa', env.DEDICATED_MIGRATION_DATABASE_URL);
    schoolB = await provision(plans.GROWTH.id, 'filesb', env.DEDICATED_MIGRATION_DATABASE_URL_2);

    ids.session = ok(
      await call(schoolA, 'post', '/academics/sessions').send({
        name: '2026-27',
        startsOn: '2026-04-01',
        endsOn: '2027-03-31',
        isCurrent: true,
      }),
      201,
    ).id;
    ids.standard = ok(await call(schoolA, 'post', '/academics/standards').send({ name: 'Class 6' }), 201).id;
    ids.section = ok(
      await call(schoolA, 'post', '/academics/sections').send({ standardId: ids.standard, name: 'Rose' }),
      201,
    ).id;
    ids.student = ok(
      await call(schoolA, 'post', '/students').send({
        fullName: 'Fictional Card Holder',
        phone: `7${String(randomInt(100000000, 1000000000))}`,
        academicSessionId: ids.session,
        standardId: ids.standard,
        sectionId: ids.section,
        rollNumber: '7',
        parents: [{ fullName: 'Fictional Parent', relation: 'MOTHER', phone: '9876500011' }],
      }),
      201,
    ).id;
    ids.studentB = ok(await call(schoolB, 'post', '/students').send({ fullName: 'Fictional Other Student' }), 201).id;

    const email = `files-teacher-${randomUUID().slice(0, 8)}@example.com`;
    ok(
      await call(schoolA, 'post', '/teachers').send({
        fullName: 'Fictional Files Teacher',
        email,
        permissions: ['academic:mark_student_attendance'],
      }),
      201,
    );
    teacher = { instituteId: schoolA.instituteId, token: await tenantLogin(email) };
  });

  afterAll(disconnectDatabase);

  describe('student photos and documents', () => {
    it('stores a photo, never exposes the storage key, and serves it through a signed link', async () => {
      const png = makePng({ alpha: true });
      const doc = ok(
        await upload(schoolA, `/students/${ids.student}/documents`, png, 'face.png', { documentType: 'PHOTO' }),
        201,
      );
      expect(doc).toMatchObject({ documentType: 'PHOTO', contentType: 'image/png', sizeBytes: png.length });
      expect(doc.storageKey).toBeUndefined();
      ids.photo = doc.id;

      const link = ok(await call(schoolA, 'get', `/students/${ids.student}/photo`));
      expect(link.url).toMatch(/^\/api\/v1\/files\//);
      const file = await fetchLink(link.url);
      expect(file.status).toBe(200);
      expect(file.headers['content-type']).toBe('image/png');
      expect(file.headers['x-content-type-options']).toBe('nosniff');
      expect(file.headers['content-security-policy']).toContain('sandbox');
      expect(Buffer.compare(file.body, png)).toBe(0);
    });

    it('rejects tampered and foreign download links', async () => {
      const link = ok(await call(schoolA, 'get', `/students/${ids.student}/photo`));
      const [payload, signature] = link.url.split('/').pop().split('.');
      const forged = Buffer.from(
        JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), e: 4102444800 }),
      ).toString('base64url');
      expect((await request(app).get(`/api/v1/files/${forged}.${signature}`)).status).toBe(404);
      expect((await request(app).get('/api/v1/files/not-a-token')).status).toBe(404);
    });

    it('keeps one live photo: a new photo archives the previous one', async () => {
      const second = ok(
        await upload(schoolA, `/students/${ids.student}/documents`, makePng(), 'face2.png', {
          documentType: 'PHOTO',
        }),
        201,
      );
      const list = ok(await call(schoolA, 'get', `/students/${ids.student}/documents`));
      const photos = list.filter((d) => d.documentType === 'PHOTO');
      expect(photos.map((p) => p.id)).toEqual([second.id]);
    });

    it('accepts a PDF document but not a PDF photo', async () => {
      const doc = ok(
        await upload(schoolA, `/students/${ids.student}/documents`, makePdf(), 'birth.pdf', {
          documentType: 'BIRTH_CERTIFICATE',
          title: 'Birth certificate',
        }),
        201,
      );
      ids.pdfDoc = doc;
      const res = await upload(schoolA, `/students/${ids.student}/documents`, makePdf(), 'x.pdf', {
        documentType: 'PHOTO',
      });
      expect(res.status).toBe(415);
      expect(errorCode(res)).toBe('UNSUPPORTED_FILE_TYPE');

      const link = ok(await call(schoolA, 'get', `/students/${ids.student}/documents/${doc.id}/download`));
      const file = await fetchLink(link.url);
      expect(file.headers['content-disposition']).toMatch(/^attachment; filename=".+\.pdf"$/);
    });

    it('sniffs content instead of trusting the name or declared type', async () => {
      const fake = Buffer.from('<script>alert(1)</script>');
      const res = await call(schoolA, 'post', `/students/${ids.student}/documents`)
        .field('documentType', 'ID_PROOF')
        .attach('file', fake, { filename: 'id.jpg', contentType: 'image/jpeg' });
      expect(res.status).toBe(415);
      expect(errorCode(res)).toBe('UNSUPPORTED_FILE_TYPE');
    });

    it('rejects files over 5 MB and requests without a file or with a bad type', async () => {
      const big = Buffer.concat([makePdf(), Buffer.alloc(5 * 1024 * 1024)]);
      const tooBig = await upload(schoolA, `/students/${ids.student}/documents`, big, 'big.pdf', {
        documentType: 'OTHER',
      });
      expect(tooBig.status).toBe(413);
      expect(errorCode(tooBig)).toBe('FILE_TOO_LARGE');

      const noFile = await call(schoolA, 'post', `/students/${ids.student}/documents`).field('documentType', 'OTHER');
      expect(noFile.status).toBe(400);

      const badType = await upload(schoolA, `/students/${ids.student}/documents`, makePdf(), 'a.pdf', {
        documentType: 'PASSPORT_SCAN',
      });
      expect(badType.status).toBe(400);
    });

    it('needs the manage-students permission to upload', async () => {
      const res = await upload(teacher, `/students/${ids.student}/documents`, makePng(), 'p.png', {
        documentType: 'PHOTO',
      });
      expect(res.status).toBe(403);
    });

    it('isolates documents between institutes', async () => {
      expect((await call(schoolB, 'get', `/students/${ids.student}/documents`)).status).toBe(404);
      expect((await call(schoolB, 'get', `/students/${ids.student}/photo`)).status).toBe(404);
      expect((await call(schoolB, 'get', `/students/${ids.studentB}/documents/${ids.pdfDoc.id}/download`)).status).toBe(
        404,
      );
      const write = await upload(schoolB, `/students/${ids.student}/documents`, makePng(), 'p.png', {
        documentType: 'PHOTO',
      });
      expect(write.status).toBe(404);
    });

    it('archives a document with optimistic locking', async () => {
      const stale = await call(schoolA, 'delete', `/students/${ids.student}/documents/${ids.pdfDoc.id}`).send({
        version: ids.pdfDoc.version + 1,
      });
      expect(stale.status).toBe(409);
      ok(
        await call(schoolA, 'delete', `/students/${ids.student}/documents/${ids.pdfDoc.id}`).send({
          version: ids.pdfDoc.version,
        }),
      );
      const list = ok(await call(schoolA, 'get', `/students/${ids.student}/documents`));
      expect(list.find((d) => d.id === ids.pdfDoc.id)).toBeUndefined();
    });
  });

  describe('bulk student import', () => {
    it('offers a CSV template with the expected columns', async () => {
      const res = await call(schoolA, 'get', '/students/imports/template?variant=school');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.text.replace(/^\uFEFF/, '').split('\r\n')[0]).toMatch(/^Full name,Gender,Date of birth,Phone/);
    });

    it('imports a CSV, resolving class and section by name', async () => {
      const csv = [
        'Full name,Gender,Date of birth,Phone,Class,Section,Roll number,Parent name,Parent relation,Parent phone',
        `"Fictional, Import One",female,15/06/2014,98765 43210,class 6,rose,21,Fictional Guardian,father,+919876543211`,
        `Fictional Import Two,MALE,2014-02-01,,Class 6,Rose,22,,,`,
        ',,,,,,,,,',
      ].join('\r\n');
      const job = ok(await upload(schoolA, '/students/imports', Buffer.from(csv), 'students.csv'), 202);
      expect(job.status).toBe('QUEUED');
      const done = await waitForImport(schoolA, job.id);
      expect(done, JSON.stringify(done.errors)).toMatchObject({ status: 'COMPLETED', totalRows: 2, importedRows: 2 });

      const list = ok(await call(schoolA, 'get', '/students?limit=100'));
      const one = list.find((s) => s.fullName === 'Fictional, Import One');
      expect(one).toMatchObject({
        sectionId: ids.section,
        academicSessionId: ids.session,
        dateOfBirth: '2014-06-15',
        phone: '9876543210',
        rollNumber: '21',
      });
      const detail = ok(await call(schoolA, 'get', `/students/${one.id}`));
      expect(detail.parents[0]).toMatchObject({ relation: 'FATHER', phone: '9876543211' });
    });

    it('imports an .xlsx workbook (shared strings, inline strings, date serials)', async () => {
      const xlsx = makeXlsx([
        ['Full name', 'Date of birth', 'Class', 'Section'],
        ['Fictional Excel Student', 41808, 'Class 6', 'Rose'],
      ]);
      const job = ok(await upload(schoolA, '/students/imports', xlsx, 'students.xlsx'), 202);
      const done = await waitForImport(schoolA, job.id);
      expect(done, JSON.stringify(done.errors)).toMatchObject({ status: 'COMPLETED', importedRows: 1 });
      const list = ok(await call(schoolA, 'get', '/students?limit=100'));
      expect(list.find((s) => s.fullName === 'Fictional Excel Student')).toMatchObject({
        dateOfBirth: '2014-06-18',
        sectionId: ids.section,
      });
    });

    it('is all-or-nothing and reports every bad row', async () => {
      const before = ok(await call(schoolA, 'get', '/students?limit=1'), 200);
      const countBefore = (await call(schoolA, 'get', '/students?limit=1')).body.meta.pagination.total;
      expect(before).toBeDefined();
      const csv = [
        'Full name,Phone,Class,Section',
        'Fictional Valid Row,9876500100,Class 6,Rose',
        'Fictional Bad Phone,12345,Class 6,Rose',
        'Fictional Bad Class,,Class 99,A',
        ',9876500101,,',
      ].join('\n');
      const job = ok(await upload(schoolA, '/students/imports', Buffer.from(csv), 'bad.csv'), 202);
      const done = await waitForImport(schoolA, job.id);
      expect(done.status).toBe('FAILED');
      expect(done.importedRows).toBe(0);
      expect(done.errors.map((e) => e.row)).toEqual([3, 4, 5]);
      expect(done.errors[1].message).toContain('Class "Class 99" does not exist');
      const countAfter = (await call(schoolA, 'get', '/students?limit=1')).body.meta.pagination.total;
      expect(countAfter).toBe(countBefore);
    });

    it('rejects files that are not spreadsheets, and headerless sheets', async () => {
      const png = await upload(schoolA, '/students/imports', makePng(), 'students.xlsx');
      expect(png.status).toBe(415);
      const job = ok(await upload(schoolA, '/students/imports', Buffer.from('a,b\n1,2\n'), 'x.csv'), 202);
      const done = await waitForImport(schoolA, job.id);
      expect(done.status).toBe('FAILED');
      expect(done.errors[0].message).toContain('Full name');
    });

    it('keeps import jobs private to the institute and to student managers', async () => {
      const jobs = ok(await call(schoolA, 'get', '/students/imports'));
      expect(jobs.length).toBeGreaterThanOrEqual(3);
      expect(jobs[0].storageKey).toBeUndefined();
      expect((await call(schoolB, 'get', `/students/imports/${jobs[0].id}`)).status).toBe(404);
      expect((await call(teacher, 'get', '/students/imports')).status).toBe(403);
    });
  });

  describe('ID cards', () => {
    it('renders one student card as a PDF', async () => {
      const res = await call(schoolA, 'get', `/students/${ids.student}/id-card`)
        .buffer(true)
        .parse((r, cb) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      const pdf = res.body.toString('latin1');
      expect(pdf.startsWith('%PDF-1.4')).toBe(true);
      expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
      expect(pdf.includes('/Subtype /Image')).toBe(true); // the live photo is embedded
    });

    it('renders a whole section, ten cards per A4 page', async () => {
      const res = await call(schoolA, 'get', `/students/id-cards?sectionId=${ids.section}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toMatch(/id-cards-class-6-rose\.pdf/);
    });

    it('validates the group and enforces isolation and permissions', async () => {
      expect((await call(schoolA, 'get', '/students/id-cards')).status).toBe(400);
      expect((await call(schoolB, 'get', `/students/${ids.student}/id-card`)).status).toBe(404);
      expect((await call(schoolB, 'get', `/students/id-cards?sectionId=${ids.section}`)).status).toBe(404);
      expect((await call(teacher, 'get', `/students/${ids.student}/id-card`)).status).toBe(403);
    });
  });

  describe('online fee payments (Razorpay)', () => {
    it('creates an order for the outstanding balance and routes it centrally', async () => {
      const invoice = await newInvoice(schoolA, ids.student, 250_001);
      ids.invoice = invoice;
      const { order, checkout } = ok(
        await call(schoolA, 'post', `/fees/invoices/${invoice.id}/online-orders`).send({}),
        201,
      );
      expect(order).toMatchObject({ amountPaise: 250_001, status: 'CREATED', invoiceId: invoice.id });
      expect(checkout).toMatchObject({ orderId: order.providerOrderId, amountPaise: 250_001, currency: 'INR' });
      ids.order = order;
      const route = await runAsOperator(() =>
        queryOne('SELECT institute_id FROM edu.fee_order_routes WHERE provider_order_id = $1', [order.providerOrderId]),
      );
      expect(route.institute_id).toBe(schoolA.instituteId);
    });

    it('refuses amounts above the balance and other institutes', async () => {
      const over = await call(schoolA, 'post', `/fees/invoices/${ids.invoice.id}/online-orders`).send({
        amountPaise: 250_002,
      });
      expect(over.status).toBe(409);
      expect((await call(schoolB, 'post', `/fees/invoices/${ids.invoice.id}/online-orders`).send({})).status).toBe(404);
      expect((await call(teacher, 'post', `/fees/invoices/${ids.invoice.id}/online-orders`).send({})).status).toBe(403);
    });

    it('settles a signature-verified checkout exactly once', async () => {
      const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const body = {
        razorpayOrderId: ids.order.providerOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: 'a'.repeat(64),
      };
      const bad = await call(schoolA, 'post', `/fees/online-orders/${ids.order.id}/verify`).send(body);
      expect(bad.status).toBe(400);
      expect(errorCode(bad)).toBe('PAYMENT_SIGNATURE_INVALID');

      body.razorpaySignature = signCheckoutForTest({
        providerOrderId: ids.order.providerOrderId,
        providerPaymentId: paymentId,
      });
      expect((await call(schoolB, 'post', `/fees/online-orders/${ids.order.id}/verify`).send(body)).status).toBe(404);
      const first = ok(await call(schoolA, 'post', `/fees/online-orders/${ids.order.id}/verify`).send(body));
      expect(first.outcome).toBe('SETTLED');
      expect(first.invoice).toMatchObject({ status: 'PAID', paidPaise: 250_001 });
      expect(first.receipt.receiptNumber).toBeTruthy();

      // The webhook for the same payment arrives afterwards: no second payment.
      const hook = await sendWebhook(captured(ids.order.providerOrderId, 250_001, paymentId));
      expect(hook.status).toBe(200);
      expect(hook.body.data.outcome).toBe('FEE_ALREADY_PAID');
      const again = ok(await call(schoolA, 'post', `/fees/online-orders/${ids.order.id}/verify`).send(body));
      expect(again.outcome).toBe('ALREADY_PAID');

      const count = await withRoutedInstituteTransaction(
        { instituteId: schoolA.instituteId, actor: 'test:count' },
        () =>
          queryOne(
            `SELECT count(*)::int AS n, min(method::text) AS method FROM edu.payment_transactions
              WHERE institute_id = $1 AND invoice_id = $2`,
            [schoolA.instituteId, ids.invoice.id],
          ),
      );
      expect(count).toEqual({ n: 1, method: 'RAZORPAY' });
    });

    it('settles through the webhook, routed to the institute database, and ignores replays', async () => {
      const invoice = await newInvoice(schoolA, ids.student, 120_000);
      const { order } = ok(
        await call(schoolA, 'post', `/fees/invoices/${invoice.id}/online-orders`).send({ amountPaise: 20_000 }),
        201,
      );
      const mismatch = await sendWebhook(captured(order.providerOrderId, 19_999));
      expect(mismatch.body.data.outcome).toBe('FEE_AMOUNT_MISMATCH');

      const event = captured(order.providerOrderId, 20_000);
      const eventId = `evt_${randomUUID().replace(/-/g, '')}`;
      expect((await sendWebhook(event, eventId)).body.data.outcome).toBe('FEE_SETTLED');
      expect((await sendWebhook(event, eventId)).body.data.outcome).toBe('DUPLICATE_EVENT');
      expect((await sendWebhook(event)).body.data.outcome).toBe('FEE_ALREADY_PAID');

      const after = ok(await call(schoolA, 'get', `/fees/invoices/${invoice.id}`));
      expect(after).toMatchObject({ status: 'PARTIALLY_PAID', paidPaise: 20_000 });
      const orders = ok(await call(schoolA, 'get', `/fees/invoices/${invoice.id}/online-orders`));
      expect(orders[0]).toMatchObject({ status: 'PAID' });
      expect((await call(schoolB, 'get', `/fees/invoices/${invoice.id}/online-orders`)).status).toBe(404);
    });

    it('records payment.failed on the order, and flags money captured after an offline payment', async () => {
      const invoice = await newInvoice(schoolA, ids.student, 50_000);
      const { order } = ok(await call(schoolA, 'post', `/fees/invoices/${invoice.id}/online-orders`).send({}), 201);
      const failed = await sendWebhook({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: { id: 'pay_FAILED0001', order_id: order.providerOrderId, error_description: 'Card declined' },
          },
        },
      });
      expect(failed.body.data.outcome).toBe('FEE_MARKED_FAILED');
      expect(ok(await call(schoolA, 'get', `/fees/invoices/${invoice.id}/online-orders`))[0]).toMatchObject({
        status: 'FAILED',
        failureReason: 'Card declined',
      });

      // The family then pays cash; a late capture on the old order must not overpay the invoice.
      ok(
        await call(schoolA, 'post', `/fees/invoices/${invoice.id}/payments`).send({
          amountPaise: 50_000,
          method: 'CASH',
        }),
        201,
      );
      const late = await sendWebhook(captured(order.providerOrderId, 50_000));
      expect(late.body.data.outcome).toBe('FEE_NEEDS_REVIEW');
      const final = ok(await call(schoolA, 'get', `/fees/invoices/${invoice.id}`));
      expect(final).toMatchObject({ status: 'PAID', paidPaise: 50_000 });
    });
  });
};
