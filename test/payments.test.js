import { expect } from 'chai';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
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
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';

// A stand-in for the Stripe client: records what was asked, answers like Stripe would.
function fakeStripe() {
  const fake = {
    created: [],
    expired: [],
    madeCustomers: [],
    customerUpdates: [],
    states: {},
    fail: null,
    customers: {
      update: async (id, params) => {
        fake.customerUpdates.push({ id, params });
        return { id, ...params };
      },
      create: async (params, options) => {
        // Like Stripe with an idempotency key: the same key gives the same customer back.
        const known = fake.madeCustomers.find((c) => c.options.idempotencyKey === options.idempotencyKey);
        if (known) return known.result;
        const result = { id: `cus_test_${fake.madeCustomers.length + 1}`, email: params.email };
        fake.madeCustomers.push({ params, options, result });
        return result;
      },
    },
    checkout: {
      sessions: {
        create: async (params, options) => {
          if (fake.fail) throw fake.fail;
          const id = `cs_test_${fake.created.length + 1}`;
          fake.created.push({ params, options });
          return { id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: params.expires_at };
        },
        expire: async (id) => {
          fake.expired.push(id);
          fake.states[id] = 'expired';
          return { id, status: 'expired' };
        },
        // A page is open until a test says the customer paid it (states[id] = 'complete').
        retrieve: async (id) => ({ id, status: fake.states[id] ?? 'open' }),
      },
    },
  };
  return fake;
}

describe('payments: Stripe Checkout', () => {
  const t = {};
  const u = {};
  let stripe;
  let coffee;
  let shipping;
  let address;

  before(async () => {
    await startDb();
    await Promise.all([UserCollection.init(), OrderCollection.init(), TransactionCollection.init(), ProductCollection.init(), PaymentAccountCollection.init()]);
  });
  after(async () => {
    stripeGateway.client = null;
    await stopDb();
  });

  beforeEach(async () => {
    stripe = fakeStripe();
    stripeGateway.client = stripe;
    for (const [name, role] of [['ann', 'customer'], ['bob', 'customer'], ['admin', 'admin']]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name, password: PASSWORD, role }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
    coffee = await new Product({ name: 'Ethiopia Yirgacheffe', category: 'coffee', priceCents: 1450, stock: 20 }).create();
    shipping = await new ShippingMethod({ name: 'Standard', priceCents: 499, freeOverCents: 5000, countries: ['UA'] }).create();
    address = await new Address({ name: 'Ann Smith', phone: '+380 67 123 45 67', line1: '1 Khreshchatyk St', city: 'Kyiv', postalCode: '01001', country: 'UA' }).create({ actor: u.ann });
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, OrderCollection, TransactionCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, AddressCollection, CounterCollection].map((c) =>
        c.deleteMany({}),
      ),
    ),
  );

  const placeOrder = (quantity = 2) =>
    new Order({ items: [{ product: coffee.id, quantity }], addressId: address.id, shippingMethodId: shipping.id }).create({ actor: u.ann });
  const pay = (orderId, token = t.ann) => request(app).post('/api/v1/payments').set('Authorization', `Bearer ${token}`).send({ orderId });

  it('starts a Stripe Checkout page for the order and answers with its address', async () => {
    const order = await placeOrder();
    const res = await pay(order.id);
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ type: 'payment', status: 'pending', amountCents: 3399 });
    expect(res.body.details).to.deep.equal({ checkoutSessionId: 'cs_test_1', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1' });
    expect(res.body.order).to.equal(order.id);

    // The customer now has a Stripe account here, with the Stripe customer behind it.
    const [account] = await PaymentAccountCollection.find().lean();
    expect(account).to.include({ provider: 'stripe' });
    expect(String(account.customer)).to.equal(u.ann.id);
    expect(account.data).to.deep.equal({ stripeCustomerId: 'cus_test_1', cards: [] });
    expect(res.body.paymentAccount).to.equal(String(account._id));
    expect(stripe.madeCustomers[0].params).to.include({ email: 'ann@example.com', name: 'ann' });
  });

  it('Stripe is asked for exactly the order: its items at the order\'s prices, delivery, and links back', async () => {
    const order = await placeOrder();
    await coffee.update({ priceCents: 9999 }); // a price change after ordering must not reach the payment
    await pay(order.id);

    const [{ params, options }] = stripe.created;
    expect(params.mode).to.equal('payment');
    expect(params.line_items).to.deep.equal([
      { quantity: 2, price_data: { currency: 'usd', unit_amount: 1450, product_data: { name: 'Ethiopia Yirgacheffe' } } },
      { quantity: 1, price_data: { currency: 'usd', unit_amount: 499, product_data: { name: 'Delivery: Standard' } } },
    ]);
    const sum = params.line_items.reduce((total, line) => total + line.price_data.unit_amount * line.quantity, 0);
    expect(sum).to.equal(order.totalCents);

    expect(params.customer).to.equal('cus_test_1'); // Stripe shows this customer's saved cards
    expect(params.saved_payment_method_options).to.deep.equal({ payment_method_save: 'enabled' });
    expect(params.client_reference_id).to.equal(order.id);
    expect(params.metadata).to.include({ orderId: order.id, orderNumber: order.number });
    expect(params.payment_intent_data.metadata.orderId).to.equal(order.id);
    expect(params.success_url).to.equal(`${config.APP_URL}/order?id=${order.id}&payment=success`);
    expect(params.cancel_url).to.equal(`${config.APP_URL}/order?id=${order.id}&payment=cancelled`);
    expect(options.idempotencyKey).to.match(/^checkout-[a-f0-9]{24}$/);
  });

  describe('where Stripe sends the customer back', () => {
    it('the client decides, as long as it is on the shop\'s website', async () => {
      const order = await placeOrder();
      const successUrl = `${config.APP_URL}/thank-you?order=${order.id}`;
      const cancelUrl = `${config.APP_URL}/cart`;
      expect((await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${t.ann}`).send({ orderId: order.id, successUrl, cancelUrl })).status).to.equal(201);
      expect(stripe.created[0].params).to.include({ success_url: successUrl, cancel_url: cancelUrl });
    });

    it('an address on another website is refused before anything is saved or sent to Stripe', async () => {
      const order = await placeOrder();
      const res = await request(app)
        .post('/api/v1/payments')
        .set('Authorization', `Bearer ${t.ann}`)
        .send({ orderId: order.id, successUrl: 'https://evil.example/fake-thank-you' });
      expect(res.status).to.equal(400);
      expect(res.body.error.message).to.equal(settings.message('returnUrlNotAllowed', { allowed: new URL(config.APP_URL).origin }));
      expect(stripe.created).to.have.length(0);
      expect(await TransactionCollection.countDocuments()).to.equal(0);

      const notWeb = await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${t.ann}`).send({ orderId: order.id, cancelUrl: 'javascript:alert(1)' });
      expect(notWeb.status).to.equal(400);
    });

    it('without them, the defaults come from settings.links, which an admin can change', async () => {
      await settings.update({ links: { paymentSuccess: '{appUrl}/paid/{orderId}' } });
      try {
        const order = await placeOrder();
        await pay(order.id);
        expect(stripe.created[0].params.success_url).to.equal(`${config.APP_URL}/paid/${order.id}`);
        expect(stripe.created[0].params.cancel_url).to.equal(`${config.APP_URL}/order?id=${order.id}&payment=cancelled`);
      } finally {
        await settings.reset();
      }
    });
  });

  it("Stripe's page starts with the name, phone and address of the order filled in", async () => {
    const order = await placeOrder();
    await pay(order.id);
    expect(stripe.customerUpdates).to.deep.equal([
      {
        id: 'cus_test_1',
        params: {
          name: 'Ann Smith',
          phone: '+380 67 123 45 67',
          address: { line1: '1 Khreshchatyk St', line2: '', city: 'Kyiv', postal_code: '01001', country: 'UA' },
        },
      },
    ]);
  });

  it('free delivery is not a line on the Stripe page', async () => {
    const order = await placeOrder(4); // $58.00, over the $50 threshold
    await pay(order.id);
    expect(stripe.created[0].params.line_items).to.have.length(1);
    expect(order.totalCents).to.equal(5800);
  });

  it('the page stays open at least 30 minutes, and the order is not cancelled while it is open', async () => {
    const order = await placeOrder();
    // The order has only 10 minutes left to be paid.
    await OrderCollection.updateOne({ _id: order.id }, { payBy: new Date(Date.now() + 10 * 60_000) });
    const res = await pay(order.id);

    const expiresAt = new Date(res.body.expiresAt).getTime();
    expect(expiresAt - Date.now()).to.be.within(30 * 60_000, 32 * 60_000);
    expect(stripe.created[0].params.expires_at).to.equal(Math.floor(expiresAt / 1000));
    expect((await OrderCollection.findById(order.id)).payBy.getTime()).to.equal(expiresAt);

    // Long past the usual hour, the order still waits for its open payment page.
    await OrderCollection.collection.updateOne({ _id: new mongoose.Types.ObjectId(order.id) }, { $set: { createdAt: new Date(Date.now() - 5 * 60 * 60_000) } });
    expect(await Order.cancelExpired()).to.equal(0);
  });

  it('pressing "Pay" again while the page is open gives the same page, not a second one', async () => {
    const order = await placeOrder();
    const first = await pay(order.id);
    const second = await pay(order.id);
    expect(second.body.id).to.equal(first.body.id);
    expect(stripe.created).to.have.length(1);
  });

  it('a page about to close is closed on Stripe and replaced, so only one can take money', async () => {
    const order = await placeOrder();
    const first = await pay(order.id);
    await TransactionCollection.updateOne({ _id: first.body.id }, { expiresAt: new Date(Date.now() + 60_000) });

    const second = await pay(order.id);
    expect(second.body.id).to.not.equal(first.body.id);
    expect(stripe.expired).to.deep.equal(['cs_test_1']);
    expect((await TransactionCollection.findById(first.body.id)).status).to.equal('expired');
  });

  it('a page that was paid but not yet confirmed blocks a second payment (no paying twice)', async () => {
    const order = await placeOrder();
    const first = await pay(order.id);
    stripe.states[first.body.details.checkoutSessionId] = 'complete'; // paid; the webhook is still on its way

    const second = await pay(order.id);
    expect(second.status).to.equal(409);
    expect(second.body.error.message).to.equal(settings.message('paymentBeingConfirmed'));
    expect(stripe.created).to.have.length(1);
    expect(stripe.expired).to.have.length(0); // the paid page is not touched
  });

  it('a page that closed on Stripe unpaid is replaced', async () => {
    const order = await placeOrder();
    const first = await pay(order.id);
    stripe.states[first.body.details.checkoutSessionId] = 'expired';
    const second = await pay(order.id);
    expect(second.status).to.equal(201);
    expect(second.body.id).to.not.equal(first.body.id);
    expect((await TransactionCollection.findById(first.body.id)).status).to.equal('expired');
  });

  it('one Stripe customer per shop customer, however many orders and attempts', async () => {
    const first = await placeOrder();
    const second = await placeOrder();
    await Promise.all([pay(first.id), pay(second.id)]); // at the same moment, too
    expect(await PaymentAccountCollection.countDocuments()).to.equal(1);
    expect(new Set(stripe.created.map((c) => c.params.customer))).to.deep.equal(new Set(['cus_test_1']));
  });

  it('only an order waiting for payment can be paid', async () => {
    const order = await placeOrder();
    await order.update({ status: 'cancelled' }, { actor: u.ann });
    const res = await pay(order.id);
    expect(res.status).to.equal(409);
    expect(res.body.error.message).to.equal(settings.message('notPayable'));
    expect(stripe.created).to.have.length(0);
  });

  it("somebody else's order is a 404; a bad id is a 400; a guest is a 401", async () => {
    const order = await placeOrder();
    expect((await pay(order.id, t.bob)).status).to.equal(404);
    expect((await pay('nope')).status).to.equal(400);
    expect((await request(app).post('/api/v1/payments').send({ orderId: order.id })).status).to.equal(401);
    expect(stripe.created).to.have.length(0);
  });

  it('without a Stripe key the server answers 503 and nothing is saved', async () => {
    stripeGateway.client = null;
    const key = config.STRIPE_SECRET_KEY;
    config.STRIPE_SECRET_KEY = undefined;
    try {
      const order = await placeOrder();
      const res = await pay(order.id);
      expect(res.status).to.equal(503);
      expect(res.body.error.message).to.equal(settings.message('paymentsNotSetUp'));
      expect(await TransactionCollection.countDocuments()).to.equal(0);
    } finally {
      config.STRIPE_SECRET_KEY = key;
    }
  });

  it('when Stripe fails, the answer is 503 and the attempt is kept as failed', async () => {
    stripe.fail = new Error('Stripe is down');
    const realError = console.error;
    console.error = () => {};
    try {
      const order = await placeOrder();
      const res = await pay(order.id);
      expect(res.status).to.equal(503);
      expect(res.body.error.message).to.equal(settings.message('paymentProviderFailed'));
      const [saved] = await TransactionCollection.find().lean();
      expect(saved).to.include({ status: 'failed', note: 'Stripe is down' });
    } finally {
      console.error = realError;
    }
  });

  describe('GET /api/v1/transactions', () => {
    it("customers see their own orders' transactions, staff see all and can filter by order", async () => {
      const annOrder = await placeOrder();
      await pay(annOrder.id);
      const list = (query, token) => request(app).get(`/api/v1/transactions${query}`).set('Authorization', `Bearer ${token}`);

      expect((await list('', t.ann)).body.total).to.equal(1);
      expect((await list('', t.bob)).body.total).to.equal(0);
      expect((await list(`?order=${annOrder.id}`, t.bob)).body.total).to.equal(0); // not his
      expect((await list(`?order=${annOrder.id}`, t.admin)).body.items[0]).to.include({ amountCents: 3399, status: 'pending' });
      expect((await list('?type=gift', t.admin)).status).to.equal(400);
    });
  });
});
