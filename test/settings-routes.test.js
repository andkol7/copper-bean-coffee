import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { settings } from '../src/modules/settings/model.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';

describe('settings routes (admin)', () => {
  const t = {};

  before(async () => {
    await startDb();
    for (const role of ['admin', 'manager', 'customer']) {
      const email = `${role}@example.com`;
      await new User({ email, name: role, password: PASSWORD, role }).create();
      t[role] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
  });
  after(async () => {
    await settings.reset();
    await Promise.all([UserCollection, SessionCollection].map((c) => c.deleteMany({})));
    await stopDb();
  });
  afterEach(() => settings.reset());

  const read = (token) => request(app).get('/api/v1/settings').set('Authorization', `Bearer ${token}`);
  const change = (token, body) => request(app).patch('/api/v1/settings').set('Authorization', `Bearer ${token}`).send(body);

  it('only an admin reads and changes them', async () => {
    expect((await request(app).get('/api/v1/settings')).status).to.equal(401);
    expect((await read(t.manager)).status).to.equal(403);
    expect((await read(t.customer)).status).to.equal(403);
    expect((await change(t.manager, { otp: { maxAttempts: 3 } })).status).to.equal(403);

    const res = await read(t.admin);
    expect(res.status).to.equal(200);
    expect(res.body).to.have.keys('values', 'defaults', 'changed', 'about');
  });

  it('a change applies at once and comes back in the answer', async () => {
    const res = await change(t.admin, { addresses: { maxPerUser: 2 }, messages: { forbidden: 'Staff only, sorry' } });
    expect(res.status).to.equal(200);
    expect(res.body.changed).to.deep.equal({ addresses: { maxPerUser: 2 }, messages: { forbidden: 'Staff only, sorry' } });
    expect(settings.addresses.maxPerUser).to.equal(2);
    // The new text is what the API says from now on.
    expect((await read(t.manager)).body.error.message).to.equal('Staff only, sorry');

    const back = await change(t.admin, { addresses: null, messages: { forbidden: null } });
    expect(back.body.changed).to.deep.equal({});
  });

  it('refuses unknown settings, values of the wrong kind and texts with unknown placeholders', async () => {
    for (const body of [{}, { oops: { a: 1 } }, { otp: { ttl: 5 } }, { otp: { maxAttempts: 0 } }, { otp: { maxAttempts: 2.5 } }, { requestLogs: { enabled: 'yes' } }, { messages: { forbidden: '' } }]) {
      const res = await change(t.admin, body);
      expect(res.status, JSON.stringify(body)).to.equal(400);
    }
    const res = await change(t.admin, { messages: { notEnoughStock: 'Only {left} of {nmae} left' } });
    expect(res.status).to.equal(400);
    expect(res.body.error.message).to.include('{nmae}');
    expect(settings.messages.notEnoughStock).to.equal('Not enough {name} in stock (left: {left})');
  });
});
