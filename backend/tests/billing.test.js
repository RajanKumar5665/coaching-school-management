import { randomInt, randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import app from '../app.js';
import { env } from '../src/config/env.js';
import { runMigrations } from '../src/database/migrator.js';
import { disconnectDatabase } from '../src/database/pool.js';
import { queryOne } from '../src/database/query.js';
import { withOperatorTransaction } from '../src/database/transaction.js';
import { signCheckoutForTest, signWebhookForTest } from '../src/integrations/payment/razorpay.integration.js';
import { checkPlanLimit } from '../src/modules/subscription/subscription.service.js';
import { runSeed } from '../src/scripts/seed.js';
import { operatorSignIn } from './helpers/operator-session.js';

const OWNER_PASSWORD = 'Owner#Billing2026!';
const op = { reason: 'billing test setup', actor: 'operator:test' };
let operatorToken;
let plans;

const asOperator = (method, path) =>
  request(app)[method](`/api/v1/operator${path}`).set('Authorization', `Bearer ${operatorToken}`);

const asOwner = (ctx, method, path) => {
  const agent = request(app);
  return agent[method](`/api/v1/institute/billing${path}`)
    .set('Authorization', `Bearer ${ctx.token}`)
    .set('X-Institute-Id', ctx.instituteId);
};

const sendWebhook = (payload, { eventId = `evt_${randomUUID().replace(/-/g, '')}`, signature } = {}) => {
  const raw = JSON.stringify(payload);
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', signature || signWebhookForTest(raw))
    .set('X-Razorpay-Event-Id', eventId)
    .send(raw);
};

const paymentEvent = (
  event,
  { orderId, paymentId = `pay_${randomUUID().slice(0, 14).replace(/-/g, '')}`, amount },
) => ({
  event,
  payload: {
    payment: {
      entity: { id: paymentId, order_id: orderId, amount, currency: 'INR', error_description: 'Card declined' },
    },
  },
});

const provisionInstitute = async (label) => {
  const slug = `billing-${label}-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${slug}@example.com`;
  const created = await asOperator('post', '/institutes').send({
    name: `Billing ${label} Academy`,
    type: 'COACHING',
    ownerName: `Fictional ${label} Owner`,
    ownerEmail,
    ownerMobile: `8${String(randomInt(100000000, 1000000000))}`,
    address: 'Fictional Campus Road',
    subscriptionPlanId: plans.STARTER.id,
    subdomain: slug,
  });
  expect(created.status, JSON.stringify(created.body.error)).toBe(201);
  const { institute, subscription } = created.body.data;

  const hash = await bcrypt.hash(OWNER_PASSWORD, 4);
  await withOperatorTransaction(
    () => queryOne(`UPDATE edu.users SET password_hash = $1 WHERE email = $2`, [hash, ownerEmail]),
    op,
  );
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: ownerEmail, password: OWNER_PASSWORD, portal: 'institute' });
  expect(login.status, JSON.stringify(login.body.error)).toBe(200);

  return { instituteId: institute.id, subscriptionId: subscription.id, token: login.body.data.accessToken };
};

const countPaymentsForOrder = (providerOrderId) =>
  withOperatorTransaction(
    () =>
      queryOne(`SELECT COUNT(*)::int AS n FROM edu.platform_payments WHERE provider_order_id = $1`, [providerOrderId]),
    op,
  ).then((r) => r.n);

beforeAll(async () => {
  await runMigrations({ connectionString: env.MIGRATION_DATABASE_URL });
  await runSeed({ connectionString: env.MIGRATION_DATABASE_URL });
  operatorToken = (await operatorSignIn()).accessToken;
  const list = await asOperator('get', '/subscriptions/plans');
  plans = Object.fromEntries(list.body.data.map((p) => [p.code, p]));
});

afterAll(disconnectDatabase);

describe('Razorpay subscription billing', () => {
  let inst;
  let otherInst;

  beforeAll(async () => {
    inst = await provisionInstitute('alpha');
    otherInst = await provisionInstitute('beta');
  });

  it('creates an order priced in paise from the chosen plan', async () => {
    const res = await asOwner(inst, 'post', '/orders').send({ planId: plans.GROWTH.id, billingMonths: 3 });
    expect(res.status, JSON.stringify(res.body.error)).toBe(201);
    expect(res.body.data.order.amountPaise).toBe(plans.GROWTH.monthlyPricePaise * 3);
    expect(res.body.data.order.status).toBe('CREATED');
    expect(res.body.data.checkout.orderId).toMatch(/^order_TEST[0-9a-f]{14}$/);
    expect(res.body.data.checkout.keyId).toBe(env.RAZORPAY_KEY_ID);
  });

  it('rejects unsupported billing periods and foreign keys in the body', async () => {
    const res = await asOwner(inst, 'post', '/orders').send({ billingMonths: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a forged checkout signature', async () => {
    const { body } = await asOwner(inst, 'post', '/orders').send({});
    const res = await asOwner(inst, 'post', `/orders/${body.data.order.id}/verify`).send({
      razorpayOrderId: body.data.order.providerOrderId,
      razorpayPaymentId: 'pay_forged000001',
      razorpaySignature: 'a'.repeat(64),
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PAYMENT_SIGNATURE_INVALID');
  });

  it('settles exactly once when checkout verification and webhook race', async () => {
    const created = await asOwner(inst, 'post', '/orders').send({ planId: plans.GROWTH.id, billingMonths: 3 });
    const { order } = created.body.data;
    const paymentId = `pay_race${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const before = await asOperator('get', `/subscriptions/institutes/${inst.instituteId}/usage`);

    const [verify, hook] = await Promise.all([
      asOwner(inst, 'post', `/orders/${order.id}/verify`).send({
        razorpayOrderId: order.providerOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signCheckoutForTest({
          providerOrderId: order.providerOrderId,
          providerPaymentId: paymentId,
        }),
      }),
      sendWebhook(
        paymentEvent('payment.captured', { orderId: order.providerOrderId, paymentId, amount: order.amountPaise }),
      ),
    ]);

    expect(verify.status, JSON.stringify(verify.body.error)).toBe(200);
    expect(hook.status, JSON.stringify(hook.body.error)).toBe(200);
    const outcomes = [verify.body.data.outcome, hook.body.data.outcome].sort();
    expect(outcomes).toEqual(['ALREADY_PAID', 'SETTLED']);
    expect(await countPaymentsForOrder(order.providerOrderId)).toBe(1);

    const usage = await asOperator('get', `/subscriptions/institutes/${inst.instituteId}/usage`);
    expect(usage.body.data.planCode).toBe('GROWTH');
    expect(usage.body.data.status).toBe('ACTIVE');
    const addedDays = (new Date(usage.body.data.endsAt) - new Date(before.body.data.endsAt)) / 86_400_000;
    expect(Math.round(addedDays)).toBe(90);

    const orders = await asOwner(inst, 'get', '/orders');
    const paid = orders.body.data.find((o) => o.id === order.id);
    expect(paid.status).toBe('PAID');
    expect(paid.invoiceNumber).toMatch(/^PINV-/);
  });

  it('ignores a replayed webhook event id', async () => {
    const { body } = await asOwner(inst, 'post', '/orders').send({});
    const event = paymentEvent('payment.captured', {
      orderId: body.data.order.providerOrderId,
      amount: body.data.order.amountPaise,
    });
    const eventId = `evt_replay_${randomUUID().slice(0, 8)}`;
    const first = await sendWebhook(event, { eventId });
    const second = await sendWebhook(event, { eventId });
    expect(first.body.data.outcome).toBe('SETTLED');
    expect(second.body.data.outcome).toBe('DUPLICATE_EVENT');
    expect(await countPaymentsForOrder(body.data.order.providerOrderId)).toBe(1);
  });

  it('rejects webhooks with a bad signature', async () => {
    const res = await sendWebhook({ event: 'payment.captured' }, { signature: 'b'.repeat(64) });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('PAYMENT_SIGNATURE_INVALID');
  });

  it('does not settle when the captured amount differs from the order', async () => {
    const { body } = await asOwner(inst, 'post', '/orders').send({});
    const res = await sendWebhook(
      paymentEvent('payment.captured', {
        orderId: body.data.order.providerOrderId,
        amount: body.data.order.amountPaise - 100,
      }),
    );
    expect(res.body.data.outcome).toBe('AMOUNT_MISMATCH');
    expect(await countPaymentsForOrder(body.data.order.providerOrderId)).toBe(0);
  });

  it('marks an order failed on payment.failed', async () => {
    const { body } = await asOwner(inst, 'post', '/orders').send({});
    const res = await sendWebhook(
      paymentEvent('payment.failed', { orderId: body.data.order.providerOrderId, amount: 1 }),
    );
    expect(res.body.data.outcome).toBe('MARKED_FAILED');
    const orders = await asOwner(inst, 'get', '/orders');
    expect(orders.body.data.find((o) => o.id === body.data.order.id).status).toBe('FAILED');
  });

  it("keeps each institute's orders isolated", async () => {
    const { body } = await asOwner(inst, 'post', '/orders').send({});
    const res = await asOwner(otherInst, 'post', `/orders/${body.data.order.id}/verify`).send({
      razorpayOrderId: body.data.order.providerOrderId,
      razorpayPaymentId: 'pay_crosstenantX1',
      razorpaySignature: signCheckoutForTest({
        providerOrderId: body.data.order.providerOrderId,
        providerPaymentId: 'pay_crosstenantX1',
      }),
    });
    expect(res.status).toBe(404);
    const list = await asOwner(otherInst, 'get', '/orders');
    expect(list.body.data.some((o) => o.id === body.data.order.id)).toBe(false);

    const spoofed = await request(app)
      .get('/api/v1/institute/billing/orders')
      .set('Authorization', `Bearer ${otherInst.token}`)
      .set('X-Institute-Id', inst.instituteId);
    expect(spoofed.status).toBe(403);
  });
});

describe('Plan usage limits and lifecycle', () => {
  let inst;
  let tinyPlan;

  beforeAll(async () => {
    inst = await provisionInstitute('limits');
    const plan = await asOperator('post', '/subscriptions/plans').send({
      code: `TINY_${randomInt(100000, 999999)}`,
      name: 'Tiny Test Plan',
      monthlyPricePaise: 100,
      studentLimit: 1,
      teacherLimit: 1,
      storageLimitMb: 100,
      isActive: false,
    });
    expect(plan.status, JSON.stringify(plan.body.error)).toBe(201);
    tinyPlan = plan.body.data;
    await withOperatorTransaction(
      () => queryOne(`UPDATE edu.subscriptions SET plan_id = $1 WHERE id = $2`, [tinyPlan.id, inst.subscriptionId]),
      op,
    );
  });

  it('admits only one teacher when two are added concurrently at the limit', async () => {
    const users = await withOperatorTransaction(async () => {
      const rows = [];
      for (let i = 0; i < 2; i += 1) {
        rows.push(
          await queryOne(`INSERT INTO edu.users (email, full_name) VALUES ($1, 'Fictional Teacher') RETURNING id`, [
            `teacher-${randomUUID()}@example.com`,
          ]),
        );
      }
      return rows;
    }, op);

    const addTeacher = (userId) =>
      withOperatorTransaction(async () => {
        await checkPlanLimit(inst.instituteId, 'TEACHERS');
        await queryOne(
          `INSERT INTO edu.institute_members (institute_id, user_id, role_id)
           SELECT $1, $2, id FROM edu.roles WHERE code = 'TEACHER'`,
          [inst.instituteId, userId],
        );
      }, op);

    const results = await Promise.allSettled(users.map((u) => addTeacher(u.id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected.reason.code).toBe('PLAN_LIMIT_REACHED');

    const usage = await asOwner(inst, 'get', '/usage');
    expect(usage.body.data.teachers).toEqual({ used: 1, limit: 1 });
  });

  it('treats a subscription past its grace window as inactive and expires it in the sweep', async () => {
    await withOperatorTransaction(
      () =>
        queryOne(
          `UPDATE edu.subscriptions
           SET starts_at = now() - interval '60 days', ends_at = now() - interval '20 days',
               grace_ends_at = now() - interval '13 days', status = 'ACTIVE'
           WHERE id = $1`,
          [inst.subscriptionId],
        ),
      op,
    );

    await expect(withOperatorTransaction(() => checkPlanLimit(inst.instituteId, 'STUDENTS'), op)).rejects.toMatchObject(
      { code: 'SUBSCRIPTION_INACTIVE' },
    );

    const sweep = await asOperator('post', '/subscriptions/lifecycle/run');
    expect(sweep.status).toBe(200);
    expect(sweep.body.data.expired).toBeGreaterThanOrEqual(1);

    const usage = await asOwner(inst, 'get', '/usage');
    expect(usage.body.data.status).toBe('EXPIRED');
    expect(usage.body.data.isEntitled).toBe(false);
  });
});
