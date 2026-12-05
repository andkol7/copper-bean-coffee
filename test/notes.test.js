import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { NoteCollection } from '../src/modules/notes/schema.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';

describe('notes about customers (CRM)', () => {
  const t = {};
  const u = {};

  before(startDb);
  after(stopDb);
  beforeEach(async () => {
    for (const [name, role] of [['admin', 'admin'], ['mia', 'manager'], ['max', 'manager'], ['ann', 'customer']]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name: name[0].toUpperCase() + name.slice(1), password: PASSWORD, role }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => Promise.all([UserCollection, SessionCollection, NoteCollection].map((c) => c.deleteMany({}))));

  const as = (token) => ({
    list: (customer) => request(app).get(`/api/v1/notes?customer=${customer}`).set('Authorization', `Bearer ${token}`),
    write: (body) => request(app).post('/api/v1/notes').set('Authorization', `Bearer ${token}`).send(body),
    change: (id, body) => request(app).patch(`/api/v1/notes/${id}`).set('Authorization', `Bearer ${token}`).send(body),
    remove: (id) => request(app).delete(`/api/v1/notes/${id}`).set('Authorization', `Bearer ${token}`),
  });

  it('staff write notes signed with their name; the author comes from the login, not the body', async () => {
    const res = await as(t.mia).write({ customer: u.ann.id, text: '  Allergic to nuts  ', author: u.max.id });
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ customer: u.ann.id, author: u.mia.id, authorName: 'Mia', text: 'Allergic to nuts', pinned: false });
  });

  it('lists one customer\'s notes, pinned first, then newest', async () => {
    const first = (await as(t.mia).write({ customer: u.ann.id, text: 'first' })).body;
    await as(t.mia).write({ customer: u.ann.id, text: 'second' });
    await as(t.max).change(first.id, { pinned: true }); // anyone on the staff may pin
    const { body } = await as(t.max).list(u.ann.id);
    expect(body.items.map((n) => n.text)).to.deep.equal(['first', 'second']);
    expect((await as(t.mia).list(u.mia.id)).body.items).to.deep.equal([]);
  });

  it('only the author or an admin changes the text or deletes it', async () => {
    const note = (await as(t.mia).write({ customer: u.ann.id, text: 'Call after 6 pm' })).body;
    expect((await as(t.max).change(note.id, { text: 'Call never' })).status).to.equal(403);
    expect((await as(t.max).remove(note.id)).status).to.equal(403);

    const edited = await as(t.mia).change(note.id, { text: 'Call after 7 pm' });
    expect(edited.body).to.include({ text: 'Call after 7 pm' });
    expect(edited.body.editedAt).to.be.a('string');
    expect((await as(t.admin).remove(note.id)).status).to.equal(204);
    expect(await NoteCollection.countDocuments()).to.equal(0);
  });

  it('notes are about customers only; the customer never reaches them', async () => {
    expect((await as(t.mia).write({ customer: u.max.id, text: 'about a colleague' })).status).to.equal(404);
    expect((await as(t.mia).write({ customer: '507f1f77bcf86cd799439011', text: 'nobody' })).status).to.equal(404);
    expect((await as(t.mia).write({ customer: u.ann.id, text: '   ' })).status).to.equal(400);
    expect((await as(t.ann).list(u.ann.id)).status).to.equal(403);
    expect((await as(t.ann).write({ customer: u.ann.id, text: 'hi' })).status).to.equal(403);
    expect((await request(app).get(`/api/v1/notes?customer=${u.ann.id}`)).status).to.equal(401);
    expect((await as(t.mia).list('nope')).status).to.equal(400);
  });

  it('deleting the customer deletes the notes about them', async () => {
    await as(t.mia).write({ customer: u.ann.id, text: 'Allergic to nuts' });
    expect((await request(app).delete(`/api/v1/users/${u.ann.id}`).set('Authorization', `Bearer ${t.admin}`)).status).to.equal(204);
    expect(await NoteCollection.countDocuments()).to.equal(0);
  });
});
