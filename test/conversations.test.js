import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { mailer } from '../src/lib/mailer.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
import { Address } from '../src/modules/addresses/model.js';
import { ConversationCollection } from '../src/modules/conversations/schema.js';
import { CounterCollection } from '../src/modules/counters/schema.js';
import { Conversation, SiteConversation, TelegramConversation } from '../src/modules/conversations/index.js';
import { MessageCollection } from '../src/modules/messages/schema.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { Order } from '../src/modules/orders/model.js';
import { ProductCollection } from '../src/modules/products/schema.js';
import { Product } from '../src/modules/products/model.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { ShippingMethodCollection } from '../src/modules/shipping/schema.js';
import { ShippingMethod } from '../src/modules/shipping/model.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';

describe('conversations and messages', () => {
  const t = {};
  const u = {};

  before(async () => {
    await startDb();
    await ConversationCollection.init();
  });
  after(stopDb);
  beforeEach(async () => {
    for (const [name, role] of [['admin', 'admin'], ['mia', 'manager'], ['max', 'manager'], ['ann', 'customer'], ['bob', 'customer']]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name: name[0].toUpperCase() + name.slice(1), password: PASSWORD, role }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
    mailer.outbox.length = 0;
  });
  afterEach(() =>
    Promise.all(
      [UserCollection, SessionCollection, ConversationCollection, MessageCollection, OrderCollection, AddressCollection, ProductCollection, ShippingMethodCollection, CounterCollection].map(
        (c) => c.deleteMany({}),
      ),
    ),
  );

  const as = (token) => {
    const auth = (req) => req.set('Authorization', `Bearer ${token}`);
    return {
      write: (body) => auth(request(app).post('/api/v1/messages')).send(body),
      messages: (query = '') => auth(request(app).get(`/api/v1/messages${query}`)),
      conversations: (query = '') => auth(request(app).get(`/api/v1/conversations${query}`)),
      conversation: (id) => auth(request(app).get(`/api/v1/conversations/${id}`)),
      change: (id, body) => auth(request(app).patch(`/api/v1/conversations/${id}`)).send(body),
    };
  };

  it('a customer writes to the shop: one conversation, open, unread for staff, signed with their name', async () => {
    const res = await as(t.ann).write({ text: '  Do you ship to Lviv?  ', customer: u.bob.id }); // `customer` from a customer is ignored
    expect(res.status).to.equal(201);
    expect(res.body).to.include({ text: 'Do you ship to Lviv?', customer: u.ann.id, channel: 'site' });
    expect(res.body.author).to.deep.equal({ type: 'customer', user: u.ann.id, name: 'Ann' });
    expect(res.body.deliveries).to.deep.equal([]); // nothing to send: the shop reads it in the inbox
    expect(mailer.outbox).to.have.length(0);

    await as(t.ann).write({ text: 'And to Odesa?' });
    const { items } = (await as(t.ann).conversations()).body;
    expect(items).to.have.length(1);
    expect(items[0]).to.include({ status: 'open', unreadByStaff: 2, unreadByCustomer: 0 });
    expect(items[0].lastMessage).to.include({ text: 'And to Odesa?', authorType: 'customer', authorName: 'Ann' });
  });

  it('staff answer: answered, unread for the customer, the conversation is theirs, and the text goes by email', async () => {
    const conversation = (await as(t.ann).write({ text: 'Is the Kenya back?' })).body.conversation;
    const res = await as(t.mia).write({ customer: u.ann.id, text: 'Next week, Ann!' });
    expect(res.status).to.equal(201);
    expect(res.body.conversation).to.equal(conversation);
    expect(res.body.author).to.deep.equal({ type: 'staff', user: u.mia.id, name: 'Mia' });
    expect(res.body.deliveries).to.have.length(1);
    expect(res.body.deliveries[0]).to.include({ channel: 'email', status: 'sent' });

    const [email] = mailer.outbox;
    expect(email.to).to.equal('ann@example.com');
    expect(email.text).to.include('Mia from Copper Bean Coffee wrote to you');
    expect(email.text).to.include('Next week, Ann!');
    expect(email.text).to.include('/messages');

    const head = (await as(t.mia).conversation(conversation)).body;
    expect(head).to.include({ status: 'answered', unreadByCustomer: 1, assignee: u.mia.id, assigneeName: 'Mia' });

    // A second staff member answering does not take it over.
    await as(t.max).write({ customer: u.ann.id, text: 'And it is on sale.' });
    expect((await as(t.max).conversation(conversation)).body).to.include({ assignee: u.mia.id, unreadByCustomer: 2 });
  });

  it('staff may write first; they must say to whom, and only to a customer', async () => {
    const res = await as(t.mia).write({ customer: u.bob.id, text: 'Your order is ready, Bob' });
    expect(res.status).to.equal(201);
    expect((await as(t.bob).conversations()).body.items[0]).to.include({ status: 'answered', unreadByCustomer: 1 });

    expect((await as(t.mia).write({ text: 'To whom?' })).status).to.equal(400);
    expect((await as(t.mia).write({ customer: u.max.id, text: 'Staff are not customers' })).status).to.equal(404);
  });

  it('a customer sees only their own conversation and messages, without the delivery details', async () => {
    const annConversation = (await as(t.ann).write({ text: 'Ann here' })).body.conversation;
    await as(t.mia).write({ customer: u.ann.id, text: 'Hi Ann' });
    await as(t.bob).write({ text: 'Bob here' });

    const annMessages = (await as(t.ann).messages()).body.items;
    expect(annMessages.map((m) => m.text)).to.deep.equal(['Hi Ann', 'Ann here']); // newest first
    expect(annMessages[0]).to.not.have.property('deliveries');
    expect((await as(t.bob).messages(`?conversation=${annConversation}`)).body.items.map((m) => m.text)).to.deep.equal(['Bob here']); // the query is ignored
    expect((await as(t.bob).conversation(annConversation)).status).to.equal(404);

    // Staff read any conversation, and must say which.
    expect((await as(t.max).messages(`?conversation=${annConversation}`)).body.items[0].deliveries).to.have.length(1);
    expect((await as(t.max).messages()).status).to.equal(400);
    expect((await request(app).get('/api/v1/messages')).status).to.equal(401);
  });

  it('read, status and assignee: the customer may only mark as read; a new customer message opens a closed one', async () => {
    await as(t.ann).write({ text: 'Hello' });
    const id = (await as(t.mia).write({ customer: u.ann.id, text: 'Hello Ann' })).body.conversation;

    expect((await as(t.ann).change(id, { read: true })).body).to.include({ unreadByCustomer: 0, unreadByStaff: 1 });
    expect((await as(t.ann).change(id, { status: 'closed' })).status).to.equal(403);
    expect((await as(t.bob).change(id, { read: true })).status).to.equal(404);

    expect((await as(t.mia).change(id, { read: true, status: 'closed', assignee: u.max.id })).body).to.include({
      unreadByStaff: 0,
      status: 'closed',
      assignee: u.max.id,
      assigneeName: 'Max',
    });
    expect((await as(t.mia).change(id, { assignee: u.ann.id })).status).to.equal(404); // only staff look after conversations
    expect((await as(t.mia).change(id, { assignee: null })).body).to.include({ assignee: null, assigneeName: null });

    await as(t.ann).write({ text: 'One more thing' });
    expect((await as(t.mia).conversation(id)).body).to.include({ status: 'open', unreadByStaff: 1 });
  });

  it('the inbox: filters by status, assignee and unread, latest message first, with who the customer is', async () => {
    await as(t.ann).write({ text: 'From Ann' });
    await as(t.bob).write({ text: 'From Bob' });
    await as(t.mia).write({ customer: u.bob.id, text: 'Answer to Bob' });

    const all = (await as(t.max).conversations()).body.items;
    expect(all.map((c) => c.customer.name)).to.deep.equal(['Bob', 'Ann']);
    expect(all[0].customer).to.include({ id: u.bob.id, email: 'bob@example.com', guest: false });
    expect((await as(t.max).conversations('?status=open')).body.items.map((c) => c.customer.name)).to.deep.equal(['Ann']);
    expect((await as(t.mia).conversations('?assignee=me')).body.items.map((c) => c.customer.name)).to.deep.equal(['Bob']);
    expect((await as(t.mia).conversations('?assignee=none')).body.items.map((c) => c.customer.name)).to.deep.equal(['Ann']);
    expect((await as(t.max).conversations('?unread=true')).body.total).to.equal(2);
    expect((await as(t.max).conversations(`?customer=${u.ann.id}`)).body.items).to.have.length(1);
  });

  it('a message about an order: only the customer\'s own; the email names it', async () => {
    const coffee = await new Product({ name: 'Ethiopia', category: 'coffee', priceCents: 1000, stock: 10 }).create();
    const shipping = await new ShippingMethod({ name: 'Standard', priceCents: 500, countries: ['UA'] }).create();
    const address = await new Address({ name: 'Ann', phone: '+380 67 123 45 67', line1: '1 Main St', city: 'Kyiv', postalCode: '01001', country: 'UA' }).create({ actor: u.ann });
    const order = await new Order({ items: [{ product: coffee.id, quantity: 1 }], addressId: address.id, shippingMethodId: shipping.id }).create({ actor: u.ann });
    mailer.outbox.length = 0;

    expect((await as(t.ann).write({ text: 'Where is it?', order: order.id })).body).to.include({ order: order.id, orderNumber: order.number });
    expect((await as(t.bob).write({ text: 'Not mine', order: order.id })).status).to.equal(404);
    await as(t.mia).write({ customer: u.ann.id, text: 'On its way', order: order.id });
    expect(mailer.outbox[0].text).to.include(`About order ${order.number}.`);
  });

  it('a guest gets the message by email with the link to log in and answer; an email that fails is written down', async () => {
    const guest = await User.forGuestOrder({ email: 'gina@example.com', name: 'Gina' });
    await as(t.mia).write({ customer: guest.id, text: 'We have your order, Gina' });
    expect(mailer.outbox[0].to).to.equal('gina@example.com');
    expect(mailer.outbox[0].text).to.include('log in there with a code');

    const send = mailer.send;
    mailer.send = async () => {
      throw new Error('mail server down');
    };
    try {
      const res = await as(t.mia).write({ customer: guest.id, text: 'Still here' });
      expect(res.status).to.equal(201); // the message stands
      expect(res.body.deliveries[0]).to.include({ channel: 'email', status: 'failed', error: 'mail server down' });
    } finally {
      mailer.send = send;
    }
  });

  it('the customer card shows the messages in the timeline; deleting the customer deletes the conversation', async () => {
    await as(t.ann).write({ text: 'Hello shop' });
    await as(t.mia).write({ customer: u.ann.id, text: 'Hello Ann' });
    const { timeline } = (await request(app).get(`/api/v1/customers/${u.ann.id}`).set('Authorization', `Bearer ${t.mia}`)).body;
    expect(timeline.filter((e) => e.type === 'message').map((e) => [e.by, e.byName, e.text])).to.deep.equal([
      ['staff', 'Mia', 'Hello Ann'],
      ['customer', 'Ann', 'Hello shop'],
    ]);

    expect((await request(app).delete(`/api/v1/users/${u.ann.id}`).set('Authorization', `Bearer ${t.admin}`)).status).to.equal(204);
    expect(await ConversationCollection.countDocuments({ customer: u.ann.id })).to.equal(0);
    expect(await MessageCollection.countDocuments({ customer: u.ann.id })).to.equal(0);
  });

  it('a conversation from the database comes back as its channel\'s class; findOrCreate finds the same one again', async () => {
    const site = await SiteConversation.findOrCreate(u.ann.id);
    expect((await SiteConversation.findOrCreate(u.ann.id)).id).to.equal(site.id);
    expect(await Conversation.findById(site.id)).to.be.instanceOf(SiteConversation);
    const chat = { id: u.bob.id }; // any id will do for the chat here
    const telegram = await TelegramConversation.findOrCreate(chat);
    expect(await Conversation.findById(telegram.id)).to.be.instanceOf(TelegramConversation);
    expect(telegram.customer).to.equal(undefined); // nobody linked to this chat
    const { insertedId } = await ConversationCollection.collection.insertOne({ channel: 'fax', status: 'open' });
    let error;
    await Conversation.findById(insertedId).catch((err) => (error = err));
    expect(error?.message).to.include('no class for channel "fax"');
  });
});
