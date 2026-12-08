import { expect } from 'chai';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { HOUR_MS, hourStart } from '../src/lib/hours.js';
import { stripeGateway } from '../src/lib/stripe.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
import { Address } from '../src/modules/addresses/model.js';
import { CounterCollection } from '../src/modules/counters/schema.js';
import { HourlyStatCollection } from '../src/modules/hourly-stats/schema.js';
import { HourlyStat } from '../src/modules/hourly-stats/model.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { Order } from '../src/modules/orders/model.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ProductCollection } from '../src/modules/products/schema.js';
import { Product } from '../src/modules/products/model.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { settings } from '../src/modules/settings/model.js';
import { ShippingMethodCollection } from '../src/modules/shipping/schema.js';
import { ShippingMethod } from '../src/modules/shipping/model.js';
import { StripePayment } from '../src/modules/transactions/index.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const DAY_MS = 24 * HOUR_MS;

// Just enough of Stripe for a payment page and its paid report.
function fakeStripe() {
  let pages = 0;
  return {
    customers: { create: async () => ({ id: 'cus_test_1' }), update: async (id) => ({ id }) },
    checkout: {
      sessions: {
        create: async (params) => ({ id: `cs_test_${++pages}`, url: 'https://checkout.stripe.com/c/pay/x', expires_at: params.expires_at }),
        expire: async (id) => ({ id, status: 'expired' }),
        retrieve: async (id) => ({ id, status: 'open' }),
      },
    },
    paymentIntents: { retrieve: async (id) => ({ id, payment_method: { id: 'pm_test', type: 'card', card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } } }) },
  };
}

describe('UTC hours (lib/hours.js)', () => {
  it('a moment belongs to the hour it falls in', () => {
    expect(hourStart(new Date('2026-12-01T22:30:15Z')).toISOString()).to.equal('2026-12-01T22:00:00.000Z');
    expect(hourStart(new Date('2026-12-01T22:00:00Z')).toISOString()).to.equal('2026-12-01T22:00:00.000Z');
  });
});

describe('sales reports (hourly-stats)', () => {
  const t = {};
  const u = {};
  // Midnight UTC today, yesterday and the day before.
  let today;
  let yesterday;
  let dayBefore;

  before(async () => {
    await startDb();
    await Promise.all([HourlyStatCollection.init(), UserCollection.init(), OrderCollection.init(), TransactionCollection.init(), PaymentAccountCollection.init()]);
  });
  after(async () => {
    stripeGateway.client = null;
    await stopDb();
  });
  beforeEach(async () => {
    stripeGateway.client = fakeStripe();
    for (const [name, role] of [['ann', 'customer'], ['mia', 'manager'], ['adam', 'admin']]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name, password: PASSWORD, role }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
    today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    yesterday = new Date(today - DAY_MS);
    dayBefore = new Date(today - 2 * DAY_MS);
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, OrderCollection, TransactionCollection, HourlyStatCollection, PaymentAccountCollection, ProductCollection, ShippingMethodCollection, AddressCollection, CounterCollection].map((c) =>
        c.deleteMany({}),
      ),
    ),
  );

  const thisHour = async () => (await HourlyStatCollection.findOne({ hour: hourStart(new Date()) }).lean()) ?? {};

  it('counts as things happen: customers, orders, a manual and a card payment, a refund, a guest checkout', async () => {
    // Three accounts were made above; only the customer counts.
    expect(await thisHour()).to.include({ newCustomers: 1 });

    const coffee = await new Product({ name: 'Ethiopia', category: 'coffee', priceCents: 1450, stock: 20 }).create();
    const shipping = await new ShippingMethod({ name: 'Standard', priceCents: 499, countries: ['UA'] }).create();
    const address = await new Address({ name: 'Ann', phone: '+380 67 123 45 67', line1: '1 Main St', city: 'Kyiv', postalCode: '01001', country: 'UA' }).create({ actor: u.ann });
    const place = () => new Order({ items: [{ product: coffee.id, quantity: 2 }], addressId: address.id, shippingMethodId: shipping.id }).create({ actor: u.ann });

    // Paid by hand ($33.99), then $10 of it given back.
    const byHand = await place();
    await request(app).patch(`/api/v1/orders/${byHand.id}`).set('Authorization', `Bearer ${t.adam}`).send({ status: 'paid' }).expect(200);
    const manual = await TransactionCollection.findOne({ order: byHand.id, type: 'payment' }).lean();
    await request(app).post('/api/v1/refunds').set('Authorization', `Bearer ${t.adam}`).send({ paymentId: String(manual._id), amountCents: 1000 }).expect(201);

    // Paid by card ($33.99); Stripe reports it twice, it counts once.
    const byCard = await place();
    const page = (await request(app).post('/api/v1/payments').set('Authorization', `Bearer ${t.ann}`).send({ orderId: byCard.id })).body;
    const paid = { id: page.details.checkoutSessionId, status: 'complete', payment_status: 'paid', amount_total: 3399, currency: 'usd', payment_intent: 'pi_test_1' };
    expect(await StripePayment.settleCheckout(paid)).to.equal('paid');
    expect(await StripePayment.settleCheckout(paid)).to.equal('already');

    // A guest checkout: an order and a new (guest) customer.
    await request(app)
      .post('/api/v1/orders')
      .send({ items: [{ product: coffee.id, quantity: 1 }], shippingMethodId: shipping.id, email: 'gina@example.com', address: { name: 'Gina', phone: '+380 67 765 43 21', line1: '5 Sadova St', city: 'Lviv', postalCode: '79000', country: 'UA' } })
      .expect(201);

    const hour = await thisHour();
    expect(hour).to.include({ paymentsCents: 6798, payments: 2, refundsCents: 1000, refunds: 1, netCents: 5798, ordersPlaced: 3, newCustomers: 2 });
    expect(hour.byProvider).to.deep.equal({ manual: 3399, stripe: 3399 });
    expect(hour.products[coffee.id]).to.deep.equal({ name: 'Ethiopia', quantity: 4, salesCents: 5800 });

    // The report has it at once, and counting the hour again from the data gives the same numbers.
    const report = await HourlyStat.report({});
    expect(report.totals).to.include({ paymentsCents: 6798, netCents: 5798, ordersPlaced: 3, newCustomers: 2 });
    expect(report.products).to.deep.equal([{ product: coffee.id, name: 'Ethiopia', quantity: 4, salesCents: 5800 }]);
    expect(report.hours).to.have.length(1);
    expect(report.hours[0].at).to.equal(hourStart(new Date()).toISOString());
  });

  // Old data, written straight into the collections (as if from before the numbers were kept):
  // yesterday (UTC) a Stripe payment at 00:10 and a manual one at 02:00, a refund of $5 at 05:00, a
  // page still open and a failed one (no money); the day before a payment at 22:10 UTC, which is
  // already yesterday after midnight in Kyiv.
  const at = (day, minutes) => new Date(day.getTime() + minutes * 60_000);
  const iso = (day, minutes) => at(day, minutes).toISOString();
  let numbers = 0;
  const order = async (items, createdAt) =>
    (
      await OrderCollection.collection.insertOne({
        number: `CB-${++numbers}`,
        customer: new mongoose.Types.ObjectId(u.ann.id),
        items,
        totalCents: items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0),
        status: 'paid',
        createdAt,
      })
    ).insertedId;
  const money = (fields) => TransactionCollection.collection.insertOne({ customer: new mongoose.Types.ObjectId(u.ann.id), provider: 'stripe', status: 'succeeded', currency: 'usd', ...fields });
  const COFFEE = new mongoose.Types.ObjectId();
  const TEA = new mongoose.Types.ObjectId();
  async function oldSales() {
    const big = await order([{ product: COFFEE, name: 'Ethiopia', quantity: 2, unitPriceCents: 1500 }, { product: TEA, name: 'Earl Grey', quantity: 1, unitPriceCents: 900 }], at(yesterday, 5));
    const small = await order([{ product: COFFEE, name: 'Ethiopia', quantity: 1, unitPriceCents: 1500 }], at(yesterday, 60));
    const late = await order([{ product: TEA, name: 'Earl Grey', quantity: 3, unitPriceCents: 900 }], at(dayBefore, 22 * 60));
    await money({ order: big, type: 'payment', amountCents: 3900, settledAt: at(yesterday, 10) });
    await money({ order: small, type: 'payment', provider: 'manual', amountCents: 1500, settledAt: at(yesterday, 120) });
    await money({ order: big, type: 'refund', amountCents: 500, settledAt: at(yesterday, 300) });
    await money({ order: small, type: 'payment', status: 'pending', amountCents: 1500 });
    await money({ order: small, type: 'payment', status: 'failed', amountCents: 1500 });
    await money({ order: late, type: 'payment', amountCents: 2700, settledAt: at(dayBefore, 22 * 60 + 10) });
    await UserCollection.collection.updateOne({ _id: new mongoose.Types.ObjectId(u.ann.id) }, { $set: { createdAt: at(yesterday, 1) } });
    await HourlyStatCollection.deleteMany({}); // the accounts made above counted into this hour
  }

  it('recount: old data counted into hourly records, only hours that had something, the current hour left alone', async () => {
    await oldSales();
    expect((await HourlyStat.report({ from: dayBefore })).totals.paymentsCents).to.equal(0); // not counted yet
    expect(await HourlyStat.firstEvent()).to.deep.equal(at(dayBefore, 22 * 60));

    expect(await HourlyStat.recount(dayBefore)).to.equal(5);
    const report = await HourlyStat.report({ from: dayBefore });
    expect(report.hours.map((h) => [h.at, h.paymentsCents, h.refundsCents, h.netCents, h.ordersPlaced, h.newCustomers])).to.deep.equal([
      [iso(dayBefore, 22 * 60), 2700, 0, 2700, 1, 0],
      [iso(yesterday, 0), 3900, 0, 3900, 1, 1],
      [iso(yesterday, 60), 0, 0, 0, 1, 0],
      [iso(yesterday, 120), 1500, 0, 1500, 0, 0],
      [iso(yesterday, 300), 0, 500, -500, 0, 0],
    ]);
    expect(report.totals).to.include({ paymentsCents: 8100, payments: 3, refundsCents: 500, netCents: 7600, averagePaymentCents: 2700 });
    expect(report.totals.byProvider).to.deep.equal({ stripe: 6600, manual: 1500 });
    expect(report.products.map((p) => [p.name, p.quantity, p.salesCents])).to.deep.equal([
      ['Ethiopia', 3, 4500],
      ['Earl Grey', 4, 3600],
    ]);

    // Again: the same records (replaced, not added to). The current hour is never touched.
    await HourlyStatCollection.collection.insertOne({ hour: hourStart(new Date()), ordersPlaced: 7 });
    expect(await HourlyStat.recount(dayBefore)).to.equal(5);
    expect(await HourlyStatCollection.countDocuments()).to.equal(6);
    expect((await thisHour()).ordersPlaced).to.equal(7);
  });

  it("a browser's own day: Kyiv's yesterday is 22:00 UTC the day before to 22:00 UTC yesterday", async () => {
    await oldSales();
    await HourlyStat.recount(dayBefore);
    const report = await HourlyStat.report({ from: at(dayBefore, 22 * 60), to: at(yesterday, 22 * 60) });
    expect(report.totals).to.include({ paymentsCents: 8100, refundsCents: 500, netCents: 7600 });
    // A moment written with its offset means the same.
    const day = (date) => date.toISOString().slice(0, 10);
    const res = await request(app)
      .get(`/api/v1/reports/sales?from=${day(yesterday)}T00:00:00%2B02:00&to=${day(today)}T00:00:00%2B02:00`)
      .set('Authorization', `Bearer ${t.mia}`);
    expect(res.status).to.equal(200);
    expect(res.body).to.include({ from: iso(dayBefore, 22 * 60), to: iso(yesterday, 22 * 60) });
    expect(res.body.totals.netCents).to.equal(7600);
    // The UTC day yesterday leaves the 22:10 payment of the day before out.
    expect((await HourlyStat.report({ from: yesterday, to: today })).totals.netCents).to.equal(4900);
  });

  it('the period: 30 days up to the end of this hour by default, never past it, and not backwards or too long', async () => {
    const end = new Date(hourStart(new Date()).getTime() + HOUR_MS);
    const report = await HourlyStat.report({});
    expect(report).to.include({ to: end.toISOString(), from: new Date(end - 30 * DAY_MS).toISOString() });
    expect((await HourlyStat.report({ from: yesterday, to: new Date(Date.now() + 5 * DAY_MS) })).to).to.equal(end.toISOString());

    for (const period of [{ from: today, to: yesterday }, { from: new Date(today - (settings.reports.maxDays + 1) * DAY_MS), to: today }]) {
      let error;
      try {
        await HourlyStat.report(period);
      } catch (err) {
        error = err;
      }
      expect(error?.status).to.equal(400);
    }
  });

  it('GET /api/v1/reports/sales: staff only, moments checked', async () => {
    await oldSales();
    await HourlyStat.recount(dayBefore);
    const res = await request(app).get(`/api/v1/reports/sales?from=${dayBefore.toISOString()}&to=${today.toISOString()}`).set('Authorization', `Bearer ${t.mia}`);
    expect(res.status).to.equal(200);
    expect(res.body.totals.netCents).to.equal(7600);
    expect((await request(app).get('/api/v1/reports/sales').set('Authorization', `Bearer ${t.ann}`)).status).to.equal(403);
    expect((await request(app).get('/api/v1/reports/sales')).status).to.equal(401);
    for (const bad of ['1.12.2026', '2026-12-01']) {
      expect((await request(app).get(`/api/v1/reports/sales?from=${bad}`).set('Authorization', `Bearer ${t.mia}`)).status).to.equal(400);
    }
  });
});
