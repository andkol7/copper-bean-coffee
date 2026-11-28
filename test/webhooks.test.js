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
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const SECRET = 'whsec_test_secret';

// A stand-in for Stripe: payment pages, and the payment behind a paid page (with its card).
function fakeStripe() {
  const fake = {
    sessions: {}, // id -> what sessions.retrieve answers
    cardSaved: false,
    customers: {
      create: async () => ({ id: 'cus_test_1' }),
      update: async (id) => ({ id }),
    },
    checkout: {
      sessions: {
        create: async (params) => {
          const id = `cs_test_${Object.keys(fake.sessions).length + 1}`;
          fake.sessions[id] = { id, status: 'open', payment_status: 'unpaid', amount_total: null, currency: 'usd', payment_intent: null };
          return { id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: params.expires_at };
        },
        expire: async (id) => Object.assign(fake.sessions[id], { status: 'expired' }),
        retrieve: async (id) => ({ ...fake.sessions[id] }),
      },
    },
    paymentIntents: {
      retrieve: async (id) => ({
        id,
        payment_method: {
          id: 'pm_test_visa',
          type: 'card',
          customer: fake.cardSaved ? 'cus_test_1' : null,
          card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, wallet: null },
        },
      }),
    },
    // The customer pays the page on Stripe's side; returns the page as Stripe now has it.
    pay(id, amount) {
      return Object.assign(fake.sessions[id], { status: 'complete', payment_status: 'paid', amount_total: amount, payment_intent: `pi_for_${id}` });
    },
  };
  return fake;
}

// Sends an event the way Stripe does: a JSON body signed with the webhook secret.
let eventCount = 0;
function sendEvent(type, object, { id = `evt_test_${++eventCount}`, secret = SECRET } = {}) {
  const payload = JSON.stringify({ id, object: 'event', type, data: { object } });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  return request(app).post('/api/v1/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', signature).send(payload);
}

describe('Stripe webhook and payment reconciling', () => {
  const u = {};
  let token;
  let stripe;
  let order;
  let payment; // the response body of POST /payments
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
    u.ann = await new User({ email: 'ann@example.com', name: 'Ann', password: PASSWORD }).create();
    u.admin = await new User({ email: 'admin@example.com', name: 'Admin', password: PASSWORD, role: 'admin' }).create();
    token = (await request(app).post('/api/v1/auth/sessions').send({ email: 'ann@example.com', password: PASSWORD })).body.accessToken;
    const coffee = await new Product({ name: 'Ethiopia Yirgacheffe', category: 'coffee', priceCents: 1450, stock: 20 }).create();
    const shipping = await new ShippingMethod({ name: 'Standard', priceCents: 499, countries: ['UA'] }).create();
    const address = await new Address({ name: 'Ann Smith', phone: '+380 67 123 45 67', line1: '1 Khreshchatyk St', city: 'Kyiv', postalCode: '01001', country: 'UA' }).create({ actor: u.ann });
    order = await new Order({ items: [{ product: coffee.id, quantity: 2 }], addressId: address.id, shippingMethodId: shipping.id }).create({ actor: u.ann });
    payment = (await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${token}`).send({ orderId: order.id })).body;
    mailer.outbox.length = 0;
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, OrderCollection, TransactionCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, AddressCollection, CounterCollection, StripeEventCollection].map(
        (c) => c.deleteMany({}),
      ),
    ),
  );

  const sessionId = () => payment.details.checkoutSessionId;
  const savedPayment = () => TransactionCollection.findById(payment.id).lean();
  const savedOrder = () => OrderCollection.findById(order.id).lean();
  const quietly = async (fn) => {
    const realError = console.error;
    console.error = () => {};
    try {
      return await fn();
    } finally {
      console.error = realError;
    }
  };

  it('the paid page marks the payment succeeded with a copy of the card, and the order paid', async () => {
    const res = await sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399));
    expect(res.status).to.equal(200);
    expect(res.body).to.deep.equal({ received: true, outcome: 'paid' });

    const saved = await savedPayment();
    expect(saved.status).to.equal('succeeded');
    expect(saved.details).to.deep.include({ paymentIntentId: `pi_for_${sessionId()}`, methodType: 'card' });
    expect(saved.details.card).to.deep.equal({ brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030, wallet: null });

    const paid = await savedOrder();
    expect(paid.status).to.equal('paid');
    const last = paid.statusHistory.at(-1);
    expect(last).to.include({ status: 'paid', note: 'Paid by card (visa •••• 4242)' });
    expect(last.by).to.equal(undefined); // the system did it, not a person
    expect(mailer.outbox.map((m) => m.to)).to.deep.equal(['ann@example.com']); // the "paid" email
  });

  it('a card the customer chose to save goes into their payment account, once', async () => {
    stripe.cardSaved = true;
    await sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399));
    const [account] = await PaymentAccountCollection.find().lean();
    expect(account.data.cards).to.deep.equal([{ id: 'pm_test_visa', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 }]);
  });

  it('a card not saved stays only as the copy on the payment', async () => {
    await sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399));
    const [account] = await PaymentAccountCollection.find().lean();
    expect(account.data.cards).to.deep.equal([]);
  });

  it('the same event twice, or two copies at once, changes things once (Stripe sends at least once)', async () => {
    const session = stripe.pay(sessionId(), 3399);
    const first = await sendEvent('checkout.session.completed', session, { id: 'evt_same' });
    const again = await sendEvent('checkout.session.completed', session, { id: 'evt_same' });
    expect(first.body.outcome).to.equal('paid');
    expect(again.status).to.equal(200);
    expect(again.body.outcome).to.equal('duplicate');

    // A different event about the same page (async_payment_succeeded after completed) and two at once.
    const both = await Promise.all([sendEvent('checkout.session.completed', session), sendEvent('checkout.session.async_payment_succeeded', session)]);
    expect(both.map((r) => r.body.outcome)).to.deep.equal(['already', 'already']);
    expect((await savedOrder()).statusHistory.filter((h) => h.status === 'paid')).to.have.length(1);
    expect(mailer.outbox).to.have.length(1);
    expect(await StripeEventCollection.countDocuments()).to.equal(3);
  });

  it('a slower method that is not paid yet waits for async_payment_succeeded', async () => {
    const session = Object.assign(stripe.pay(sessionId(), 3399), { payment_status: 'unpaid' });
    expect((await sendEvent('checkout.session.completed', session)).body.outcome).to.equal('not-paid-yet');
    expect((await savedPayment()).status).to.equal('pending');

    session.payment_status = 'paid';
    expect((await sendEvent('checkout.session.async_payment_succeeded', session)).body.outcome).to.equal('paid');
    expect((await savedOrder()).status).to.equal('paid');
  });

  it('a slower method that failed marks the payment failed; the order still waits', async () => {
    expect((await sendEvent('checkout.session.async_payment_failed', stripe.sessions[sessionId()])).body.outcome).to.equal('failed');
    expect((await savedPayment()).status).to.equal('failed');
    expect((await savedOrder()).status).to.equal('pending_payment');
  });

  it('a page that closed unpaid marks the payment expired', async () => {
    expect((await sendEvent('checkout.session.expired', stripe.sessions[sessionId()])).body.outcome).to.equal('expired');
    expect((await savedPayment()).status).to.equal('expired');
    expect((await savedOrder()).status).to.equal('pending_payment');
  });

  it('a wrong amount is not confirmed: the payment is recorded with a note, the order is left for staff', async () => {
    const res = await quietly(() => sendEvent('checkout.session.completed', stripe.pay(sessionId(), 100)));
    expect(res.body.outcome).to.equal('amount-mismatch');
    const saved = await savedPayment();
    expect(saved.status).to.equal('succeeded');
    expect(saved.note).to.equal('Stripe charged 100 usd, the order is 3399 usd');
    expect((await savedOrder()).status).to.equal('pending_payment');
  });

  it('money for an order cancelled meanwhile is recorded, with a note to refund it', async () => {
    await (await Order.findById(order.id)).update({ status: 'cancelled' }, { actor: u.ann });
    const res = await quietly(() => sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399)));
    expect(res.body.outcome).to.equal('paid-after-cancel');
    const saved = await savedPayment();
    expect(saved.status).to.equal('succeeded');
    expect(saved.note).to.equal(settings.message('paidAfterCancel'));
    expect((await savedOrder()).status).to.equal('cancelled');
  });

  it('a page we closed while the customer was paying still counts once Stripe says it was paid', async () => {
    await TransactionCollection.updateOne({ _id: payment.id }, { status: 'expired' });
    expect((await sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399))).body.outcome).to.equal('paid');
    expect((await savedPayment()).status).to.equal('succeeded');
  });

  it('events about pages we did not make, and event types we do not use, get 200 and change nothing', async () => {
    expect((await sendEvent('checkout.session.completed', { id: 'cs_someone_else', payment_status: 'paid' })).body.outcome).to.equal('unknown');
    expect((await sendEvent('customer.created', { id: 'cus_x' })).body.outcome).to.equal('ignored');
    expect((await savedPayment()).status).to.equal('pending');
  });

  it('refuses anything not signed by Stripe with our secret, and changes nothing', async () => {
    const session = stripe.pay(sessionId(), 3399);
    const forged = await sendEvent('checkout.session.completed', session, { secret: 'whsec_somebody_else' });
    expect(forged.status).to.equal(400);
    expect(forged.body.error.message).to.equal(settings.message('webhookSignatureInvalid'));

    const unsigned = await request(app).post('/api/v1/stripe/webhook').send({ id: 'evt_x', type: 'checkout.session.completed', data: { object: session } });
    expect(unsigned.status).to.equal(400);

    // Signed, then changed on the way: the signature is over the exact bytes.
    const payload = JSON.stringify({ id: 'evt_y', type: 'checkout.session.completed', data: { object: session } });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
    const changed = await request(app)
      .post('/api/v1/stripe/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signature)
      .send(payload.replace('3399', '1'));
    expect(changed.status).to.equal(400);

    expect((await savedPayment()).status).to.equal('pending');
    expect(await StripeEventCollection.countDocuments()).to.equal(0);
  });

  it('without a webhook secret the server answers 503', async () => {
    config.STRIPE_WEBHOOK_SECRET = undefined;
    try {
      expect((await sendEvent('checkout.session.completed', stripe.pay(sessionId(), 3399))).status).to.equal(503);
    } finally {
      config.STRIPE_WEBHOOK_SECRET = SECRET;
    }
  });

  describe('without the webhook', () => {
    it('the job reconcile-payments settles a page paid on Stripe and closes one that expired', async () => {
      await TransactionCollection.collection.updateOne({ _id: new mongoose.Types.ObjectId(payment.id) }, { $set: { createdAt: new Date(Date.now() - 5 * 60_000) } }); // native: createdAt is immutable in Mongoose
      expect(await runJob('reconcile-payments')).to.equal(0); // still open on Stripe: nothing to do

      stripe.pay(sessionId(), 3399); // paid, but the webhook never came
      expect(await runJob('reconcile-payments')).to.equal(1);
      expect((await savedOrder()).status).to.equal('paid');
      expect(await runJob('reconcile-payments')).to.equal(0); // safe to run again
    });

    it('the job closes a page that expired on Stripe', async () => {
      await TransactionCollection.collection.updateOne({ _id: new mongoose.Types.ObjectId(payment.id) }, { $set: { createdAt: new Date(Date.now() - 5 * 60_000) } }); // native: createdAt is immutable in Mongoose
      stripe.sessions[sessionId()].status = 'expired';
      expect(await runJob('reconcile-payments')).to.equal(1);
      expect((await savedPayment()).status).to.equal('expired');
    });

    it('pressing Pay again after paying settles the payment on the spot instead of opening a second page', async () => {
      stripe.pay(sessionId(), 3399);
      const res = await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${token}`).send({ orderId: order.id });
      expect(res.status).to.equal(409);
      expect(res.body.error.message).to.equal(settings.message('paymentBeingConfirmed'));
      expect((await savedOrder()).status).to.equal('paid');
    });
  });
});
