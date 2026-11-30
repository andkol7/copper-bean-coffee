import { expect } from 'chai';
import mongoose from 'mongoose';
import request from 'supertest';
import Stripe from 'stripe';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { runJob } from '../src/jobs/index.js';
import { mailer } from '../src/lib/mailer.js';
import { stripeGateway } from '../src/lib/stripe.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
import { Address } from '../src/modules/addresses/model.js';
import { CounterCollection } from '../src/modules/counters/schema.js';
import { Customer } from '../src/modules/customers/model.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { Order } from '../src/modules/orders/model.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ProductCollection } from '../src/modules/products/schema.js';
import { Product } from '../src/modules/products/model.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { settings } from '../src/modules/settings/model.js';
import { ShippingMethodCollection } from '../src/modules/shipping/schema.js';
import { ShippingMethod } from '../src/modules/shipping/model.js';
import { StripeEventCollection } from '../src/modules/stripe-events/schema.js';
import { StripePayment } from '../src/modules/transactions/index.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const SECRET = 'whsec_test_secret';

// A stand-in for Stripe: payment pages, the payment behind a paid page, and refunds.
function fakeStripe() {
  const fake = {
    sessions: {},
    issued: [], // the refunds Stripe has, newest last
    refundCalls: 0,
    refundStatus: 'succeeded', // what a new refund answers with
    refundFail: null,
    customers: { create: async () => ({ id: 'cus_test_1' }), update: async (id) => ({ id }) },
    checkout: {
      sessions: {
        create: async (params) => {
          const id = `cs_test_${Object.keys(fake.sessions).length + 1}`;
          fake.sessions[id] = { id, status: 'open' };
          return { id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: params.expires_at };
        },
        expire: async (id) => Object.assign(fake.sessions[id], { status: 'expired' }),
        retrieve: async (id) => ({ ...fake.sessions[id] }),
      },
    },
    paymentIntents: {
      retrieve: async (id) => ({ id, payment_method: { id: 'pm_test_visa', type: 'card', customer: null, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } } }),
    },
    refunds: {
      create: async (params, options) => {
        fake.refundCalls++;
        if (fake.refundFail) throw fake.refundFail;
        // Like Stripe with an idempotency key: the same key gives the same refund back.
        const known = fake.issued.find((r) => r.key === options.idempotencyKey);
        if (known) return known;
        const refund = { id: `re_test_${fake.issued.length + 1}`, key: options.idempotencyKey, payment_intent: params.payment_intent, amount: params.amount, currency: 'usd', status: fake.refundStatus, metadata: params.metadata };
        fake.issued.push(refund);
        return refund;
      },
      list: async ({ payment_intent }) => ({ data: fake.issued.filter((r) => r.payment_intent === payment_intent) }),
      retrieve: async (id) => fake.issued.find((r) => r.id === id),
    },
  };
  return fake;
}

describe('refunds', () => {
  const u = {};
  const t = {};
  let stripe;
  let coffee;
  let order;
  let payment;
  let realSecret;

  before(async () => {
    await startDb();
    await Promise.all([OrderCollection.init(), TransactionCollection.init(), PaymentAccountCollection.init(), UserCollection.init()]);
    realSecret = config.STRIPE_WEBHOOK_SECRET;
    config.STRIPE_WEBHOOK_SECRET = SECRET;
  });
  after(async () => {
    config.STRIPE_WEBHOOK_SECRET = realSecret;
    stripeGateway.client = null;
    await stopDb();
  });

  beforeEach(async () => {
    stripe = fakeStripe();
    stripeGateway.client = stripe;
    for (const [name, role] of [['ann', 'customer'], ['manager', 'manager'], ['admin', 'admin']]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name, password: PASSWORD, role }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
    coffee = await new Product({ name: 'Ethiopia Yirgacheffe', category: 'coffee', priceCents: 1450, stock: 20 }).create();
    const shipping = await new ShippingMethod({ name: 'Standard', priceCents: 499, countries: ['UA'] }).create();
    const address = await new Address({ name: 'Ann Smith', phone: '+380 67 123 45 67', line1: '1 Khreshchatyk St', city: 'Kyiv', postalCode: '01001', country: 'UA' }).create({ actor: u.ann });
    order = await new Order({ items: [{ product: coffee.id, quantity: 2 }], addressId: address.id, shippingMethodId: shipping.id }).create({ actor: u.ann });
    // Paid by card: the page is made, then Stripe reports it paid ($33.99).
    const started = (await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${t.ann}`).send({ orderId: order.id })).body;
    const sessionId = started.details.checkoutSessionId;
    await StripePayment.settleCheckout({ id: sessionId, status: 'complete', payment_status: 'paid', amount_total: 3399, currency: 'usd', payment_intent: 'pi_test_1' });
    payment = started;
    mailer.outbox.length = 0;
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, OrderCollection, TransactionCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, AddressCollection, CounterCollection, StripeEventCollection].map(
        (c) => c.deleteMany({}),
      ),
    ),
  );

  const refund = (body, token = t.admin) => request(app).post('/api/v1/refunds').set('Authorization', `Bearer ${token}`).send(body);
  const savedOrder = () => OrderCollection.findById(order.id).lean();
  const savedPayment = () => TransactionCollection.findById(payment.id).lean();
  const stock = async () => (await ProductCollection.findById(coffee.id).lean()).stock;
  const sendEvent = (type, object) => {
    const payload = JSON.stringify({ id: `evt_${Math.random().toString(36).slice(2)}`, object: 'event', type, data: { object } });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
    return request(app).post('/api/v1/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', signature).send(payload);
  };

  it('a full refund: money back through Stripe, the order refunded, stock back, the customer told', async () => {
    expect(await stock()).to.equal(18);
    const res = await refund({ paymentId: payment.id, reason: 'Changed their mind' });
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ type: 'refund', status: 'succeeded', amountCents: 3399, payment: payment.id, reason: 'Changed their mind' });
    expect(res.body.details.refundId).to.equal('re_test_1');

    const [asked] = stripe.issued;
    expect(asked).to.include({ payment_intent: 'pi_test_1', amount: 3399, key: `refund-${res.body.id}` });
    expect(asked.metadata).to.deep.equal({ transactionId: res.body.id, orderId: order.id });

    expect((await savedPayment()).refundedCents).to.equal(3399);
    const refunded = await savedOrder();
    expect(refunded).to.include({ status: 'refunded', refundedCents: 3399 });
    expect(refunded.statusHistory.at(-1)).to.include({ status: 'refunded', note: 'Refunded $33.99: Changed their mind' });
    expect(String(refunded.statusHistory.at(-1).by)).to.equal(u.admin.id);
    expect(await stock()).to.equal(20); // not shipped yet: back on the shelf

    expect(mailer.outbox).to.have.length(1);
    expect(mailer.outbox[0]).to.include({ to: 'ann@example.com', subject: `Refund of $33.99 for order ${order.number}` });
    expect(mailer.outbox[0].text).to.include('Reason: Changed their mind').and.include('$33.99 of $33.99');
  });

  it('parts: the order stays paid until all the money is back, and each part is in the history', async () => {
    const first = await refund({ paymentId: payment.id, amountCents: 1000 });
    expect(first.status).to.equal(201);
    let saved = await savedOrder();
    expect(saved).to.include({ status: 'paid', refundedCents: 1000 });
    expect(saved.statusHistory.at(-1)).to.include({ status: 'paid', note: 'Refunded $10.00' });
    expect(mailer.outbox[0].text).to.include('Reason: not given').and.include('$10.00 of $33.99');

    const rest = await refund({ paymentId: payment.id }); // no amount: everything left
    expect(rest.body.amountCents).to.equal(2399);
    saved = await savedOrder();
    expect(saved).to.include({ status: 'refunded', refundedCents: 3399 });
  });

  it('never more than was paid: too much is a 409 that says what is left, and nothing goes to Stripe', async () => {
    await refund({ paymentId: payment.id, amountCents: 3000 });
    const tooMuch = await refund({ paymentId: payment.id, amountCents: 500 });
    expect(tooMuch.status).to.equal(409);
    expect(tooMuch.body.error.message).to.equal(settings.message('refundTooLarge', { left: '$3.99' }));
    expect(stripe.refundCalls).to.equal(1);

    await refund({ paymentId: payment.id });
    const nothingLeft = await refund({ paymentId: payment.id });
    expect(nothingLeft.status).to.equal(409);
  });

  it('two full refunds at the same moment: one goes through, the other is refused', async () => {
    const results = await Promise.all([refund({ paymentId: payment.id }), refund({ paymentId: payment.id })]);
    expect(results.map((r) => r.status).sort()).to.deep.equal([201, 409]);
    expect(stripe.refundCalls).to.equal(1);
    expect((await savedPayment()).refundedCents).to.equal(3399);
    expect(await stock()).to.equal(20); // released once, not twice
  });

  it('a shipped order refunded in full: refunded, but the stock stays (the goods are with the customer)', async () => {
    await (await Order.findById(order.id)).update({ status: 'shipped' }, { actor: u.manager });
    await refund({ paymentId: payment.id });
    expect((await savedOrder()).status).to.equal('refunded');
    expect(await stock()).to.equal(18);
  });

  it('only an admin: a manager and the customer get 403, a guest 401', async () => {
    expect((await refund({ paymentId: payment.id }, t.manager)).status).to.equal(403);
    expect((await refund({ paymentId: payment.id }, t.ann)).status).to.equal(403);
    expect((await request(app).post('/api/v1/refunds').send({ paymentId: payment.id })).status).to.equal(401);
    expect(stripe.refundCalls).to.equal(0);
  });

  it('nobody can just set "refunded": the status follows the money', async () => {
    const res = await request(app).patch(`/api/v1/orders/${order.id}`).set('Authorization', `Bearer ${t.admin}`).send({ status: 'refunded' });
    expect(res.status).to.equal(403);
    expect((await savedOrder()).status).to.equal('paid');
  });

  it('only a payment that went through; a refund or an unknown id is a 404; bad input is a 400', async () => {
    await TransactionCollection.updateOne({ _id: payment.id }, { status: 'pending' });
    const notPaid = await refund({ paymentId: payment.id });
    expect(notPaid.status).to.equal(409);
    expect(notPaid.body.error.message).to.equal(settings.message('refundNotPossible'));
    await TransactionCollection.updateOne({ _id: payment.id }, { status: 'succeeded' });

    const done = await refund({ paymentId: payment.id, amountCents: 100 });
    expect((await refund({ paymentId: done.body.id })).status).to.equal(404); // a refund is not a payment
    expect((await refund({ paymentId: '0123456789abcdef01234567' })).status).to.equal(404);
    expect((await refund({ paymentId: payment.id, amountCents: 0 })).status).to.equal(400);
    expect((await refund({ paymentId: payment.id, amountCents: 1.5 })).status).to.equal(400);
  });

  it('Stripe refusing: 409 with its reason, the refund kept as failed, the money free to refund again', async () => {
    stripe.refundFail = Object.assign(new Error('Charge ch_1 has a dispute'), { type: 'StripeInvalidRequestError' });
    const res = await refund({ paymentId: payment.id });
    expect(res.status).to.equal(409);
    expect(res.body.error.message).to.equal(settings.message('refundRefused', { reason: 'Charge ch_1 has a dispute' }));
    const [failed] = await TransactionCollection.find({ type: 'refund' }).lean();
    expect(failed.status).to.equal('failed');
    expect(failed.details.failure).to.equal('Charge ch_1 has a dispute');
    expect((await savedPayment()).refundedCents).to.equal(0);
    expect((await savedOrder()).status).to.equal('paid');

    stripe.refundFail = null;
    expect((await refund({ paymentId: payment.id })).status).to.equal(201);
  });

  it('Stripe down: 503, and the money is free again', async () => {
    stripe.refundFail = new Error('connect ETIMEDOUT');
    const realError = console.error;
    console.error = () => {};
    try {
      expect((await refund({ paymentId: payment.id })).status).to.equal(503);
    } finally {
      console.error = realError;
    }
    expect((await savedPayment()).refundedCents).to.equal(0);
  });

  describe('Stripe reporting later', () => {
    it('a pending refund waits; charge.refund.updated settles it once, however many times it comes', async () => {
      stripe.refundStatus = 'pending';
      const res = await refund({ paymentId: payment.id });
      expect(res.body.status).to.equal('pending');
      expect((await savedOrder()).status).to.equal('paid');
      expect(mailer.outbox).to.have.length(0);

      stripe.issued[0].status = 'succeeded';
      const outcomes = await Promise.all([sendEvent('charge.refund.updated', stripe.issued[0]), sendEvent('charge.refund.updated', stripe.issued[0])]);
      expect(outcomes.map((r) => r.body.outcome).sort()).to.deep.equal(['already', 'refunded']);
      expect((await savedOrder()).status).to.equal('refunded');
      expect(mailer.outbox).to.have.length(1);
    });

    it("a Dashboard refund's reason reaches the customer in our words; the staff note does not", async () => {
      stripe.issued.push({ id: 're_dashboard', payment_intent: 'pi_test_1', amount: 1000, currency: 'usd', status: 'succeeded', reason: 'duplicate', metadata: {} });
      await sendEvent('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: 'pi_test_1' });
      expect(mailer.outbox.at(-1).text).to.include(settings.message('refundReasonDuplicate'));
      expect((await savedOrder()).statusHistory.at(-1).note).to.equal(`Refunded $10.00: ${settings.message('refundReasonDuplicate')}`);

      // The order's money as each one sees it: staff get the note, the customer does not.
      const list = (token) => request(app).get(`/api/v1/transactions?order=${payment.order}&type=refund`).set('Authorization', `Bearer ${token}`);
      expect((await list(t.admin)).body.items[0]).to.include({ note: settings.message('refundMadeInStripe'), reason: settings.message('refundReasonDuplicate') });
      const [own] = (await list(t.ann)).body.items;
      expect(own).to.include({ reason: settings.message('refundReasonDuplicate') }).and.not.have.property('note');
    });

    it('a refund that fails later frees the money and leaves the order as it was', async () => {
      stripe.refundStatus = 'pending';
      await refund({ paymentId: payment.id });
      Object.assign(stripe.issued[0], { status: 'failed', failure_reason: 'expired_or_canceled_card' });
      expect((await sendEvent('charge.refund.updated', stripe.issued[0])).body.outcome).to.equal('refund-failed');
      expect((await savedPayment()).refundedCents).to.equal(0);
      const [failed] = await TransactionCollection.find({ type: 'refund' }).lean();
      expect(failed).to.deep.include({ status: 'failed', details: { refundId: 're_test_1', failure: 'expired_or_canceled_card' } });
    });

    it('a refund made in the Stripe Dashboard is recorded too, so the shop and Stripe agree', async () => {
      stripe.issued.push({ id: 're_dashboard', payment_intent: 'pi_test_1', amount: 3399, currency: 'usd', status: 'succeeded', metadata: {} });
      const res = await sendEvent('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: 'pi_test_1' });
      expect(res.body.outcome).to.equal('refunded');
      const [recorded] = await TransactionCollection.find({ type: 'refund' }).lean();
      expect(recorded).to.include({ status: 'succeeded', amountCents: 3399, note: settings.message('refundMadeInStripe') });
      expect(recorded.createdBy).to.equal(undefined);
      expect(recorded.details.refundId).to.equal('re_dashboard');
      expect((await savedPayment()).refundedCents).to.equal(3399);
      const saved = await savedOrder();
      expect(saved.status).to.equal('refunded');
      expect(saved.statusHistory.at(-1).by).to.equal(undefined); // nobody in the shop did it
      // The customer reads no staff note: no reason picked in the Dashboard is "not given".
      expect(recorded.reason).to.equal(undefined);
      expect(mailer.outbox.at(-1).text).to.include(`Reason: ${settings.message('refundNoReason')}`).and.not.include(settings.message('refundMadeInStripe'));

      // charge.refunded again (Stripe sends it for every refund of the charge): nothing new.
      expect((await sendEvent('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: 'pi_test_1' })).body.outcome).to.equal('already');
      expect(await TransactionCollection.countDocuments({ type: 'refund' })).to.equal(1);
    });

    it('our own refund in charge.refunded is matched, not recorded twice', async () => {
      await refund({ paymentId: payment.id, amountCents: 1000 });
      await sendEvent('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: 'pi_test_1' });
      expect(await TransactionCollection.countDocuments({ type: 'refund' })).to.equal(1);
      expect((await savedPayment()).refundedCents).to.equal(1000);
    });

    it('the job reconcile-payments settles a pending refund when the webhook was lost', async () => {
      stripe.refundStatus = 'pending';
      const res = await refund({ paymentId: payment.id });
      await TransactionCollection.collection.updateOne({ _id: new mongoose.Types.ObjectId(res.body.id) }, { $set: { createdAt: new Date(Date.now() - 5 * 60_000) } });
      expect(await runJob('reconcile-payments')).to.equal(0); // still pending on Stripe
      stripe.issued[0].status = 'succeeded';
      expect(await runJob('reconcile-payments')).to.equal(1);
      expect((await savedOrder()).status).to.equal('refunded');
    });
  });

  describe('manual payments', () => {
    let cash;

    beforeEach(async () => {
      const address = await AddressCollection.findOne().lean();
      cash = await new Order({ items: [{ product: coffee.id, quantity: 1 }], addressId: String(address._id), shippingMethodId: String((await ShippingMethodCollection.findOne().lean())._id) }).create({
        actor: u.ann,
      });
      const res = await request(app).patch(`/api/v1/orders/${cash.id}`).set('Authorization', `Bearer ${t.admin}`).send({ status: 'paid', note: 'Bank transfer' });
      expect(res.status).to.equal(200);
    });

    it('marking an order paid by hand records a manual payment for its total', async () => {
      const [paid] = await TransactionCollection.find({ order: cash.id }).lean();
      expect(paid).to.include({ type: 'payment', status: 'succeeded', amountCents: 1949, note: 'Bank transfer' });
      expect(String(paid.createdBy)).to.equal(u.admin.id);
      const account = await PaymentAccountCollection.findById(paid.paymentAccount).lean();
      expect(account).to.include({ provider: 'manual' });
    });

    it('a manual payment is refunded without Stripe: recorded as done at once', async () => {
      const [paid] = await TransactionCollection.find({ order: cash.id }).lean();
      const res = await refund({ paymentId: String(paid._id), reason: 'Paid back in cash' });
      expect(res.status).to.equal(201);
      expect(res.body.status).to.equal('succeeded');
      expect(stripe.refundCalls).to.equal(0);
      expect((await OrderCollection.findById(cash.id).lean()).status).to.equal('refunded');
    });
  });

  it('a customer has "spent" only what was not given back', async () => {
    await refund({ paymentId: payment.id, amountCents: 1000 });
    const profile = await Customer.profile(u.ann.id);
    expect(profile.stats.spentCents).to.equal(2399);
  });
});

