import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { stripeGateway } from '../src/lib/stripe.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const VISA = { id: 'pm_visa', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 };
const MASTERCARD = { id: 'pm_mc', brand: 'mastercard', last4: '4444', expMonth: 1, expYear: 2031 };

describe('saved cards: GET and DELETE /api/v1/cards', () => {
  const t = {};
  const u = {};
  let detached;
  let detachError;

  before(async () => {
    await startDb();
    await PaymentAccountCollection.init();
  });
  after(async () => {
    stripeGateway.client = null;
    await stopDb();
  });
  beforeEach(async () => {
    detached = [];
    detachError = null;
    stripeGateway.client = {
      paymentMethods: {
        detach: async (id) => {
          if (detachError) throw detachError;
          detached.push(id);
          return { id, customer: null };
        },
      },
    };
    for (const name of ['ann', 'bob']) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name, password: PASSWORD }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
    await PaymentAccountCollection.create({ customer: u.ann.id, provider: 'stripe', data: { stripeCustomerId: 'cus_ann', cards: [VISA, MASTERCARD] } });
  });
  afterEach(() => Promise.all([UserCollection, SessionCollection, PaymentAccountCollection].map((c) => c.deleteMany({}))));

  const list = (token) => request(app).get('/api/v1/cards').set('Authorization', `Bearer ${token}`);
  const forget = (id, token = t.ann) => request(app).delete(`/api/v1/cards/${id}`).set('Authorization', `Bearer ${token}`);
  const cardsLeft = async () => (await PaymentAccountCollection.findOne({ customer: u.ann.id }).lean()).data.cards.map((c) => c.id);

  it('lists your own saved cards; somebody without any gets an empty list', async () => {
    expect((await list(t.ann)).body.items).to.deep.equal([VISA, MASTERCARD]);
    expect((await list(t.bob)).body.items).to.deep.equal([]);
    expect((await request(app).get('/api/v1/cards')).status).to.equal(401);
  });

  it('forgets a card here and detaches it on Stripe, so Stripe stops offering it', async () => {
    expect((await forget('pm_visa')).status).to.equal(204);
    expect(detached).to.deep.equal(['pm_visa']);
    expect(await cardsLeft()).to.deep.equal(['pm_mc']);
  });

  it('somebody else\'s card or an unknown one is a 404, and Stripe is not asked; a wrong id is a 400', async () => {
    expect((await forget('pm_visa', t.bob)).status).to.equal(404);
    expect((await forget('pm_nothing')).status).to.equal(404);
    expect((await forget('not-a-card')).status).to.equal(400);
    expect(detached).to.deep.equal([]);
    expect(await cardsLeft()).to.deep.equal(['pm_visa', 'pm_mc']);
  });

  it('a card Stripe no longer has is still forgotten here; Stripe being down keeps it', async () => {
    detachError = Object.assign(new Error('No such PaymentMethod'), { code: 'resource_missing' });
    expect((await forget('pm_visa')).status).to.equal(204);
    expect(await cardsLeft()).to.deep.equal(['pm_mc']);

    detachError = Object.assign(new Error('Stripe is down'), { type: 'StripeConnectionError' });
    expect((await forget('pm_mc')).status).to.equal(503);
    expect(await cardsLeft()).to.deep.equal(['pm_mc']);
  });
});
