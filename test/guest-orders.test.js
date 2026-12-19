import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { mailer } from '../src/lib/mailer.js';
import { stripeGateway } from '../src/lib/stripe.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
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
      [UserCollection, AddressCollection, SessionCollection, OtpCodeCollection, OrderCollection, TransactionCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, CounterCollection].map((c) =>
        c.deleteMany({}),
      ),
    ),
  );

  const order = (body) => request(app).post('/api/v1/orders').send({ items: [{ product: coffee.id, quantity: 2 }], shippingMethodId: shipping.id, ...body });
  const guestOrder = () => order({ email: GUEST, address: ADDRESS });
  const open = (id, token) => request(app).get(`/api/v1/orders/${id}`).set('X-Order-Token', token);
  const login = (body) => request(app).post('/api/v1/auth/sessions').send(body);
  const loginWithCode = async (email) => {
    mailer.outbox.length = 0;
    await request(app).post('/api/v1/auth/otp').send({ email });
    return login({ email, code: mailer.outbox[0].text.match(/\b(\d{6})\b/)[1] });
  };

  it('a guest orders with an email and a typed address: a guest user is made, and the order key comes once', async () => {
    const res = await guestOrder();
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ status: 'pending_payment', totalCents: 3699 });
    const guest = await User.findByEmail(GUEST);
    expect(guest).to.include({ name: 'Gina Guest', role: 'customer', guest: true });
    expect(res.body.customer).to.equal(guest.id);
    expect(res.body.statusHistory[0].by).to.equal(guest.id); // placed by the customer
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
    const wrongLast = body.guestToken.endsWith('A') ? 'B' : 'A'; // always differs from the real one
    expect((await open(body.id, `${body.guestToken.slice(0, -1)}${wrongLast}`)).status).to.equal(404);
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
    expect(res.body.customer).to.equal(body.customer);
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

  it('one email, one customer: the next guest order joins the same guest; a refused order makes no guest', async () => {
    const first = (await guestOrder()).body;
    const second = (await order({ email: 'guest.buyer@example.com', address: { ...ADDRESS, name: 'Gina G.' } })).body;
    expect(second.customer).to.equal(first.customer);
    expect(await UserCollection.countDocuments({ email: 'guest.buyer@example.com' })).to.equal(1);
    expect((await User.findById(first.customer)).name).to.equal('Gina Guest'); // the first name stays

    const refused = await order({ email: 'nobody@example.com', address: { ...ADDRESS, country: 'PL' } }); // no delivery there
    expect(refused.status).to.equal(400);
    expect(await User.findByEmail('nobody@example.com')).to.equal(null);
  });

  it('the typed address is kept as the guest\'s saved address: once, not past the limit; never for an account', async () => {
    const { body } = await guestOrder();
    const saved = () => AddressCollection.find({ user: body.customer }).lean();
    expect(await saved()).to.have.length(1);
    expect((await saved())[0]).to.include({ name: 'Gina Guest', line1: '5 Sadova St', city: 'Lviv', country: 'UA' });
    await guestOrder(); // the same address again
    await order({ email: GUEST, address: { ...ADDRESS, line2: 'flat 3' } }); // another one
    expect((await saved()).map((a) => a.line2 ?? null)).to.have.members([null, 'flat 3']);

    // After logging in with a code, the address is there to order with.
    const token = (await loginWithCode(GUEST)).body.accessToken;
    expect((await request(app).get('/api/v1/addresses').set('Authorization', `Bearer ${token}`)).body.items).to.have.length(2);

    // Somebody who is not logged in cannot add addresses to an account by ordering with its email.
    const owner = await new User({ email: 'owner@example.com', name: 'Owner', password: PASSWORD }).create();
    await order({ email: 'owner@example.com', address: ADDRESS });
    expect(await AddressCollection.countDocuments({ user: owner.id })).to.equal(0);
  });

  it('two guest orders at the same moment with a new email make one guest, not two', async () => {
    const both = await Promise.all([guestOrder(), guestOrder()]);
    expect(both.map((r) => r.status)).to.deep.equal([201, 201]);
    expect(both[0].body.customer).to.equal(both[1].body.customer);
  });

  it('the email of an account: the order is theirs, its email links to the order page (they can log in)', async () => {
    const owner = await new User({ email: GUEST, name: 'Gina Account', password: PASSWORD }).create();
    const { body } = await guestOrder();
    expect(body.customer).to.equal(owner.id);
    expect(body.guestToken).to.be.a('string'); // this page still opens it without a login
    expect(mailer.outbox[0].text).to.include(`/order?id=${body.id}`);
    expect(mailer.outbox[0].text).to.not.include('#token=');
    const mine = await request(app).get('/api/v1/orders').set('Authorization', `Bearer ${(await login({ email: GUEST, password: PASSWORD })).body.accessToken}`);
    expect(mine.body.items.map((o) => o.number)).to.deep.equal([body.number]);
  });

  describe('a guest becoming an account', () => {
    it('registering with a guest email is refused: it proves nothing about the email', async () => {
      await guestOrder();
      const res = await request(app).post('/api/v1/users').send({ email: GUEST, name: 'Somebody', password: PASSWORD });
      expect(res.status).to.equal(409);
      expect(res.body.error.message).to.include('a code sent to the email');
      expect((await login({ email: GUEST, password: PASSWORD })).status).to.equal(401); // a guest has no password
    });

    it('logging in with an email code turns the guest into an account with the orders, and a first password is set without a current one', async () => {
      const { body } = await guestOrder();
      const res = await loginWithCode(GUEST);
      expect(res.status).to.equal(201);
      expect(res.body.user.emailVerifiedAt).to.be.a('string');
      expect(res.body.user).to.not.have.property('guest');
      const token = res.body.accessToken;

      const mine = await request(app).get('/api/v1/orders').set('Authorization', `Bearer ${token}`);
      expect(mine.body.items.map((o) => o.number)).to.deep.equal([body.number]);
      expect((await open(body.id, body.guestToken)).status).to.equal(200); // the old link still works

      const me = await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
      expect(me.body.hasPassword).to.equal(false);
      expect((await request(app).patch('/api/v1/users/me').set('Authorization', `Bearer ${token}`).send({ password: 'my first password' })).status).to.equal(200);
      expect((await login({ email: GUEST, password: 'my first password' })).status).to.equal(201);

      // From now on a current password is needed again.
      const again = (await login({ email: GUEST, password: 'my first password' })).body.accessToken;
      expect((await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${again}`)).body.hasPassword).to.equal(true);
      expect((await request(app).patch('/api/v1/users/me').set('Authorization', `Bearer ${again}`).send({ password: 'another password' })).status).to.equal(400);
    });
  });
});
