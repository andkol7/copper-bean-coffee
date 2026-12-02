import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { mailer } from '../src/lib/mailer.js';
import { stripeGateway } from '../src/lib/stripe.js';
import { CounterCollection } from '../src/modules/counters/schema.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { Order } from '../src/modules/orders/model.js';
import { OtpCodeCollection } from '../src/modules/otp/schema.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ProductCollection } from '../src/modules/products/schema.js';
import { Product } from '../src/modules/products/model.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { ShippingMethodCollection } from '../src/modules/shipping/schema.js';
import { ShippingMethod } from '../src/modules/shipping/model.js';
import { StripePayment } from '../src/modules/transactions/index.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const GUEST = 'Guest.Buyer@Example.com';
const ADDRESS = { name: 'Gina Guest', phone: '+380 67 765 43 21', line1: '5 Sadova St', city: 'Lviv', postalCode: '79000', country: 'UA' };

// Just enough of Stripe for a guest's payment page and its webhook.
function fakeStripe() {
  const fake = {
    created: [],
    customers: { create: async () => ({ id: 'cus_test_1' }), update: async () => ({}) },
    checkout: {
      sessions: {
        create: async (params, options) => {
          fake.created.push({ params, options });
          return { id: `cs_test_${fake.created.length}`, url: 'https://checkout.stripe.com/c/pay/x' };
        },
        retrieve: async (id) => ({ id, status: 'open' }),
        expire: async (id) => ({ id, status: 'expired' }),
      },
    },
    paymentIntents: {
      retrieve: async (id) => ({ id, payment_method: { id: 'pm_guest', type: 'card', customer: null, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } } }),
    },
  };
  return fake;
}

describe('guest orders', () => {
  let stripe;
  let coffee;
  let shipping;

  before(async () => {
    await startDb();
    await Promise.all([UserCollection.init(), OrderCollection.init(), TransactionCollection.init(), PaymentAccountCollection.init()]);
  });
  after(async () => {
    stripeGateway.client = null;
    await stopDb();
  });
  beforeEach(async () => {
    stripe = fakeStripe();
    stripeGateway.client = stripe;
    coffee = await new Product({ name: 'Colombia Huila', category: 'coffee', priceCents: 1600, stock: 10 }).create();
    shipping = await new ShippingMethod({ name: 'Standard', priceCents: 499, countries: ['UA'] }).create();
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, OtpCodeCollection, OrderCollection, TransactionCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, CounterCollection].map((c) =>
        c.deleteMany({}),
      ),
    ),
  );

  const order = (body) => request(app).post('/api/v1/orders').send({ items: [{ product: coffee.id, quantity: 2 }], shippingMethodId: shipping.id, ...body });
  const guestOrder = () => order({ email: GUEST, address: ADDRESS });
  const open = (id, token) => request(app).get(`/api/v1/orders/${id}`).set('X-Order-Token', token);

  it('a guest orders with an email and a typed address, and gets the key to the order once', async () => {
    const res = await guestOrder();
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ status: 'pending_payment', totalCents: 3699 });
    expect(res.body).to.not.have.property('customer');
    expect(res.body.guest).to.deep.equal({ email: 'guest.buyer@example.com', name: 'Gina Guest' });
    expect(res.body.shippingAddress).to.include({ city: 'Lviv', country: 'UA' });
    expect(res.body.guestToken).to.equal(Order.guestToken(res.body.id));
    expect((await Product.findById(coffee.id)).stock).to.equal(8); // reserved like any order

    // The email goes to the guest, with a link that opens the order (the token after #).
    expect(mailer.outbox[0].to).to.equal('guest.buyer@example.com');
    expect(mailer.outbox[0].text).to.include(`/order?id=${res.body.id}#token=${res.body.guestToken}`);
  });

  it('either a saved address (logged in) or email and address (guest): never both, never neither', async () => {
    expect((await order({ addressId: coffee.id, email: GUEST, address: ADDRESS })).status).to.equal(400);
    expect((await order({})).status).to.equal(400);
    expect((await order({ email: GUEST })).status).to.equal(400);
    expect((await order({ addressId: coffee.id })).status).to.equal(401); // a saved address needs its owner
  });

  it('the guest link opens the order; a wrong token is a 404; no token and no login is a 401', async () => {
    const { body } = await guestOrder();
    expect((await open(body.id, body.guestToken)).body.number).to.equal(body.number);
    expect((await open(body.id, `${body.guestToken.slice(0, -1)}A`)).status).to.equal(404);
    const other = (await guestOrder()).body;
    expect((await open(body.id, other.guestToken)).status).to.equal(404); // one order's key does not open another
    expect((await request(app).get(`/api/v1/orders/${body.id}`)).status).to.equal(401);
    // Only to look and pay: changing a status always needs a login.
    expect((await request(app).patch(`/api/v1/orders/${body.id}`).set('X-Order-Token', body.guestToken).send({ status: 'cancelled' })).status).to.equal(401);
  });

  it('a guest pays with the link: Stripe gets only the email, nothing is saved for later', async () => {
    const { body } = await guestOrder();
    const res = await request(app).post('/api/v1/payments').set('X-Order-Token', body.guestToken).send({ orderId: body.id });
    expect(res.status).to.equal(201);
    expect(res.body).to.not.have.property('customer');
    expect(res.body).to.not.have.property('paymentAccount');
    const { params } = stripe.created[0];
    expect(params.customer_email).to.equal('guest.buyer@example.com');
    expect(params).to.not.have.any.keys('customer', 'saved_payment_method_options');
    expect(await PaymentAccountCollection.countDocuments()).to.equal(0);

    // Without the token nobody pays for it, logged in or not.
    expect((await request(app).post('/api/v1/payments').send({ orderId: body.id })).status).to.equal(401);

    // Stripe reports it paid: the order is paid, the card copied onto the payment.
    const outcome = await StripePayment.settleCheckout({ id: 'cs_test_1', payment_status: 'paid', amount_total: 3699, currency: 'usd', payment_intent: 'pi_guest' });
    expect(outcome).to.equal('paid');
    expect((await OrderCollection.findById(body.id)).status).to.equal('paid');
    expect((await TransactionCollection.findOne()).details.card).to.include({ brand: 'visa', last4: '4242' });
  });

  describe('joining guest orders to an account', () => {
    const login = (body) => request(app).post('/api/v1/auth/sessions').send(body);
    const loginWithCode = async (email) => {
      mailer.outbox.length = 0;
      await request(app).post('/api/v1/auth/otp').send({ email });
      return login({ email, code: mailer.outbox[0].text.match(/\b(\d{6})\b/)[1] });
    };

    it('a password login does not join them: registering with an email proves nothing', async () => {
      const { body } = await guestOrder();
      await new User({ email: GUEST, name: 'Somebody', password: PASSWORD }).create();
      const res = await login({ email: GUEST, password: PASSWORD });
      expect(res.status).to.equal(201);
      expect((await OrderCollection.findById(body.id)).customer).to.equal(undefined);
    });

    it('logging in with an email code proves the email: the orders and their payments join the account', async () => {
      const { body } = await guestOrder();
      await request(app).post('/api/v1/payments').set('X-Order-Token', body.guestToken).send({ orderId: body.id });
      const user = await new User({ email: GUEST, name: 'Gina', password: PASSWORD }).create();

      const res = await loginWithCode(GUEST);
      expect(res.status).to.equal(201);
      expect(res.body.user.emailVerifiedAt).to.be.a('string');
      expect(String((await OrderCollection.findById(body.id)).customer)).to.equal(user.id);
      expect(String((await TransactionCollection.findOne({ order: body.id })).customer)).to.equal(user.id);

      const mine = await request(app).get('/api/v1/orders').set('Authorization', `Bearer ${res.body.accessToken}`);
      expect(mine.body.items.map((o) => o.number)).to.deep.equal([body.number]);
      expect((await open(body.id, body.guestToken)).status).to.equal(200); // the old link still works

      // Later guest orders with the same email join at the next login, a password one too now.
      const later = (await guestOrder()).body;
      await login({ email: GUEST, password: PASSWORD });
      expect(String((await OrderCollection.findById(later.id)).customer)).to.equal(user.id);
    });

    it('somebody else\'s guest orders stay where they are', async () => {
      const { body } = await order({ email: 'other@example.com', address: ADDRESS });
      await new User({ email: GUEST, name: 'Gina', password: PASSWORD }).create();
      await loginWithCode(GUEST);
      expect((await OrderCollection.findById(body.id)).customer).to.equal(undefined);
    });
  });
});
