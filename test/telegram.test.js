import { expect } from 'chai';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { mailer } from '../src/lib/mailer.js';
import { telegramGateway } from '../src/lib/telegram.js';
import { ConversationCollection } from '../src/modules/conversations/schema.js';
import { MessageCollection } from '../src/modules/messages/schema.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { OtpCodeCollection } from '../src/modules/otp/schema.js';
import { SessionCollection } from '../src/modules/sessions/schema.js';
import { settings } from '../src/modules/settings/model.js';
import { TelegramChatCollection, TelegramLinkCollection, TelegramUpdateCollection } from '../src/modules/telegram/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { User } from '../src/modules/users/model.js';
import { Order } from '../src/modules/orders/model.js';
import { startDb, stopDb } from './helpers/db.js';

const app = createApp();
const PASSWORD = 'correct horse';
const SECRET = 'test-webhook-secret-0123456789';
const ANN_CHAT = 5001;
const BOB_CHAT = 5002;

describe('telegram: linking a chat to an account', () => {
  const saved = {};
  let sent; // what the server sent to Telegram: [{ method, params }]
  let refuse; // chat ids Telegram answers 403 for (the person blocked the bot)
  let updateId = 1;
  const t = {};
  const u = {};

  before(async () => {
    await startDb();
    for (const key of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_WEBHOOK_SECRET']) saved[key] = config[key];
    Object.assign(config, { TELEGRAM_BOT_TOKEN: '123:test-token', TELEGRAM_BOT_USERNAME: 'TestShopBot', TELEGRAM_WEBHOOK_SECRET: SECRET });
  });
  after(async () => {
    Object.assign(config, saved);
    await stopDb();
  });

  beforeEach(async () => {
    sent = [];
    refuse = new Set();
    // A fake Bot API: records every call and answers like Telegram does.
    telegramGateway.fetch = async (url, init) => {
      const method = url.split('/').at(-1);
      const params = JSON.parse(init.body);
      sent.push({ method, params });
      if (refuse.has(params.chat_id)) return { status: 403, json: async () => ({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }) };
      return { status: 200, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
    };
    for (const [name, extra] of [['ann', {}], ['bob', {}]]) {
      const email = `${name}@example.com`;
      u[name] = await new User({ email, name: name[0].toUpperCase() + name.slice(1), password: PASSWORD, ...extra }).create();
      t[name] = (await request(app).post('/api/v1/auth/sessions').send({ email, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => Promise.all([UserCollection, SessionCollection, OtpCodeCollection, OrderCollection, TelegramChatCollection, TelegramLinkCollection, TelegramUpdateCollection, ConversationCollection, MessageCollection].map((c) => c.deleteMany({}))));

  // A private message to the bot, as Telegram would deliver it to the webhook.
  const write = (chatId, text, { type = 'private', username = 'ann_tg', id = updateId++ } = {}) =>
    request(app)
      .post('/api/v1/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', SECRET)
      .send({ update_id: id, message: { message_id: id, date: 0, text, chat: { id: chatId, type }, from: { id: chatId, first_name: 'Ann', last_name: 'Tg', username } } });
  const repliesTo = (chatId) => sent.filter((m) => m.method === 'sendMessage' && m.params.chat_id === chatId).map((m) => m.params.text);
  const lastReply = (chatId) => repliesTo(chatId).at(-1);
  const myChat = (token) => request(app).get('/api/v1/telegram/chat').set('Authorization', `Bearer ${token}`);
  const newLink = (token) => request(app).post('/api/v1/telegram/links').set('Authorization', `Bearer ${token}`);
  const tokenOf = (url) => new URL(url).searchParams.get('start');

  it('a link from the account page links the chat whose Start it was; it works once', async () => {
    expect((await myChat(t.ann)).body).to.deep.equal({ bot: 'TestShopBot', linked: false });

    const link = await newLink(t.ann);
    expect(link.status).to.equal(201);
    expect(link.body.url).to.match(/^https:\/\/t\.me\/TestShopBot\?start=[\w-]{32}$/);
    expect(new Date(link.body.expiresAt) - Date.now()).to.be.closeTo(settings.telegram.linkMinutes * 60_000, 5000);
    expect(await TelegramLinkCollection.findOne({ tokenHash: tokenOf(link.body.url) })).to.equal(null); // only the hash is stored

    const res = await write(ANN_CHAT, `/start ${tokenOf(link.body.url)}`);
    expect(res.body).to.deep.equal({ ok: true, outcome: 'linked-by-link' });
    expect(lastReply(ANN_CHAT)).to.equal(settings.botText('linked', { name: 'Ann', email: 'ann@example.com' }));
    expect((await myChat(t.ann)).body).to.include({ linked: true, username: 'ann_tg', name: 'Ann Tg', blocked: false });

    // The same link again (from another chat): used up.
    expect((await write(BOB_CHAT, `/start ${tokenOf(link.body.url)}`)).body.outcome).to.equal('link-expired');
    expect(await TelegramChatCollection.findOne({ chatId: BOB_CHAT }).lean()).to.not.have.property('user');
  });

  it('an expired, unknown or replaced link links nothing', async () => {
    const first = tokenOf((await newLink(t.ann)).body.url);
    const second = tokenOf((await newLink(t.ann)).body.url); // a new link replaces the first
    expect((await write(ANN_CHAT, `/start ${first}`)).body.outcome).to.equal('link-expired');
    expect((await write(ANN_CHAT, '/start not-a-real-token')).body.outcome).to.equal('link-expired');
    await TelegramLinkCollection.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    expect((await write(ANN_CHAT, `/start ${second}`)).body.outcome).to.equal('link-expired');
    expect((await myChat(t.ann)).body.linked).to.equal(false);
  });

  it('linking by a code from the email: the bot asks for the email, the code comes back, the chat is linked', async () => {
    // (the email says what the code is for: linking Telegram, not logging in)
    expect((await write(ANN_CHAT, 'Where is my order?')).body.outcome).to.equal('message'); // goes to the shop
    expect(lastReply(ANN_CHAT)).to.include('send /link first'); // nothing private before linking

    expect((await write(ANN_CHAT, '/link')).body.outcome).to.equal('ask-email');
    expect((await write(ANN_CHAT, 'not an email')).body.outcome).to.equal('not-an-email');
    expect((await write(ANN_CHAT, '  ANN@example.com ')).body.outcome).to.equal('code-sent');
    expect(lastReply(ANN_CHAT)).to.include('If ann@example.com has an account, we have emailed a 6-digit code to it.');
    expect(mailer.outbox.map((m) => m.to)).to.deep.equal(['ann@example.com']);
    expect(mailer.outbox[0].subject).to.match(/^Your code to link Telegram: \d{6}$/);
    const code = mailer.outbox[0].text.match(/\b(\d{6})\b/)[1];

    expect((await write(ANN_CHAT, 'hello')).body.outcome).to.equal('ask-code');
    expect((await write(ANN_CHAT, code === '000000' ? '111111' : '000000')).body.outcome).to.equal('code-wrong');
    expect((await write(ANN_CHAT, code)).body.outcome).to.equal('linked-by-code');
    expect((await myChat(t.ann)).body.linked).to.equal(true);
    expect((await User.findById(u.ann.id)).emailVerifiedAt).to.be.instanceOf(Date); // the email is proven
  });

  it('a mistyped email can be corrected while the bot waits for the code', async () => {
    await write(ANN_CHAT, '/link');
    expect((await write(ANN_CHAT, 'anne@example.com')).body.outcome).to.equal('code-sent'); // a typo: no such account
    expect(mailer.outbox).to.have.length(0);
    expect((await write(ANN_CHAT, 'ann@example.com')).body.outcome).to.equal('code-sent'); // instead of the code
    const code = mailer.outbox[0].text.match(/\b(\d{6})\b/)[1];
    expect((await write(ANN_CHAT, code)).body.outcome).to.equal('linked-by-code');
  });

  it('an email with no account gets the same answer and no email; a guest who proves the email becomes an account', async () => {
    await write(ANN_CHAT, '/link');
    await write(ANN_CHAT, 'nobody@example.com');
    expect(lastReply(ANN_CHAT)).to.equal('If nobody@example.com has an account, we have emailed a 6-digit code to it. Send the code here (or another email, if this one is wrong).');
    expect(mailer.outbox).to.have.length(0);
    expect((await write(ANN_CHAT, '123456')).body.outcome).to.equal('code-wrong');

    const guest = await User.forGuestOrder({ email: 'guest@example.com', name: 'Gus' });
    await write(BOB_CHAT, '/link');
    await write(BOB_CHAT, 'guest@example.com');
    const code = mailer.outbox.at(-1).text.match(/\b(\d{6})\b/)[1];
    expect((await write(BOB_CHAT, code)).body.outcome).to.equal('linked-by-code');
    const after = await User.findById(guest.id);
    expect(after.guest).to.equal(undefined);
    expect(after.emailVerifiedAt).to.be.instanceOf(Date);
  });

  it('one chat may ask for only so many codes an hour', async () => {
    await settings.update({ telegram: { codesPerHour: 2 }, otp: { resendCooldownSeconds: 1 } });
    try {
      await write(ANN_CHAT, '/link');
      expect((await write(ANN_CHAT, 'a1@example.com')).body.outcome).to.equal('code-sent');
      await write(ANN_CHAT, '/link');
      expect((await write(ANN_CHAT, 'a2@example.com')).body.outcome).to.equal('code-sent');
      await write(ANN_CHAT, '/link');
      expect((await write(ANN_CHAT, 'a3@example.com')).body.outcome).to.equal('too-many-codes');
      // A new hour starts the count again.
      await TelegramChatCollection.updateOne({ chatId: ANN_CHAT }, { 'codes.since': new Date(Date.now() - 3_700_000) });
      expect((await write(ANN_CHAT, 'a3@example.com')).body.outcome).to.equal('code-sent');
    } finally {
      await settings.reset();
    }
  });

  it('an account has one chat: linking another chat unlinks the first and tells it', async () => {
    await write(ANN_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`);
    await write(BOB_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`, { username: 'other' });
    expect(lastReply(ANN_CHAT)).to.equal('Your shop account ann@example.com was linked to another Telegram chat, so this one is not linked any more.');
    expect((await myChat(t.ann)).body.username).to.equal('other');
    expect(await TelegramChatCollection.countDocuments({ user: u.ann.id })).to.equal(1);
  });

  it('/link on a linked chat says so; /unlink and the account page both unlink', async () => {
    await write(ANN_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`);
    expect((await write(ANN_CHAT, '/link')).body.outcome).to.equal('already-linked');
    expect((await write(ANN_CHAT, '/start')).body.outcome).to.equal('welcome');
    expect(lastReply(ANN_CHAT)).to.include('Hello again, Ann');
    expect((await write(ANN_CHAT, '/unlink')).body.outcome).to.equal('unlinked');
    expect((await myChat(t.ann)).body.linked).to.equal(false);

    await write(ANN_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`);
    expect((await request(app).delete('/api/v1/telegram/chat').set('Authorization', `Bearer ${t.ann}`)).status).to.equal(204);
    expect(lastReply(ANN_CHAT)).to.equal('This chat is not linked to a shop account any more.');
    expect((await myChat(t.ann)).body.linked).to.equal(false);
  });

  it('a deleted account is unlinked', async () => {
    await write(ANN_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`);
    await (await User.findById(u.ann.id)).delete();
    expect(await TelegramChatCollection.findOne({ chatId: ANN_CHAT }).lean()).to.not.have.property('user');
  });

  it('only Telegram may call the webhook; an update sent twice is handled once; groups are ignored', async () => {
    const forged = await request(app).post('/api/v1/telegram/webhook').set('X-Telegram-Bot-Api-Secret-Token', 'wrong-secret-0123456789').send({ update_id: 1 });
    expect(forged.status).to.equal(401);
    expect((await request(app).post('/api/v1/telegram/webhook').send({ update_id: 1 })).status).to.equal(401);

    expect((await write(ANN_CHAT, '/help', { id: 900 })).body.outcome).to.equal('help');
    expect((await write(ANN_CHAT, '/help', { id: 900 })).body.outcome).to.equal('duplicate');
    expect(repliesTo(ANN_CHAT)).to.have.length(1);

    expect((await write(-100123, '/link', { type: 'group' })).body.outcome).to.equal('ignored');
    expect(sent.filter((m) => m.params.chat_id === -100123)).to.have.length(0);
  });

  it('a blocked bot stops writing until the person writes again', async () => {
    refuse.add(ANN_CHAT);
    expect((await write(ANN_CHAT, '/help')).body.outcome).to.equal('help'); // still a 200 for Telegram
    expect((await TelegramChatCollection.findOne({ chatId: ANN_CHAT }).lean()).blockedAt).to.be.instanceOf(Date);
    refuse.delete(ANN_CHAT);
    await write(ANN_CHAT, '/help'); // writing again unblocks
    expect((await TelegramChatCollection.findOne({ chatId: ANN_CHAT }).lean()).blockedAt).to.equal(undefined);
  });

  it('without a bot set up: the page is told, and no link is made', async () => {
    const username = config.TELEGRAM_BOT_USERNAME;
    config.TELEGRAM_BOT_USERNAME = undefined;
    try {
      expect((await myChat(t.ann)).body).to.deep.equal({ bot: null, linked: false });
      expect((await newLink(t.ann)).status).to.equal(503);
      expect(await TelegramLinkCollection.countDocuments()).to.equal(0);
    } finally {
      config.TELEGRAM_BOT_USERNAME = username;
    }
  });

  it('only logged-in people have a chat to ask about', async () => {
    expect((await request(app).get('/api/v1/telegram/chat')).status).to.equal(401);
    expect((await request(app).post('/api/v1/telegram/links')).status).to.equal(401);
  });

  // ---------- Step 2: the menu and orders ----------

  // A press on an inline button, as Telegram delivers it.
  const press = (chatId, data, { id = updateId++ } = {}) =>
    request(app)
      .post('/api/v1/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', SECRET)
      .send({ update_id: id, callback_query: { id: `cb${id}`, data, from: { id: chatId, first_name: 'Ann' }, message: { message_id: 1, chat: { id: chatId, type: 'private' } } } });
  const lastMessage = (chatId) => sent.filter((m) => m.method === 'sendMessage' && m.params.chat_id === chatId).at(-1)?.params;
  const linkAnn = async () => write(ANN_CHAT, `/start ${tokenOf((await newLink(t.ann)).body.url)}`);
  let orderNumber;
  beforeEach(() => {
    orderNumber = 1001;
  });
  const placeOrder = (customer, extra = {}) =>
    OrderCollection.create({
      number: `CB-${orderNumber++}`,
      customer,
      items: [{ product: customer, name: 'Colombia Huila', unitPriceCents: 1450, quantity: 2 }],
      subtotalCents: 2900,
      shipping: { method: customer, name: 'Standard', priceCents: 499 },
      shippingAddress: { name: 'Ann', phone: '+380670000000', line1: '1 Main St', city: 'Kyiv', postalCode: '01001', country: 'UA' },
      totalCents: 3399,
      ...extra,
    });

  it('help and the menu depend on whether the chat is linked', async () => {
    await write(ANN_CHAT, '/help');
    expect(lastReply(ANN_CHAT)).to.include('/link').and.not.include('/orders');
    expect(lastMessage(ANN_CHAT)).to.not.have.property('reply_markup');
    expect((await write(ANN_CHAT, '/orders')).body.outcome).to.equal('not-linked');

    await linkAnn();
    expect(lastMessage(ANN_CHAT).reply_markup.inline_keyboard).to.deep.equal([[{ text: 'My orders', callback_data: 'orders' }]]);
    await write(ANN_CHAT, '/help');
    expect(lastReply(ANN_CHAT)).to.include('/orders').and.not.include('/link ');
  });

  it('My orders lists the latest ones as buttons; a press shows one order, only your own', async () => {
    await linkAnn();
    expect((await write(ANN_CHAT, '/orders')).body.outcome).to.equal('no-orders');
    expect(lastReply(ANN_CHAT)).to.include('http://localhost:3000/'); // locally the address goes into the text

    const old = await placeOrder(u.ann._id ?? u.ann.id, { status: 'shipped' });
    const fresh = await placeOrder(u.ann.id, { payBy: new Date('2026-12-12T21:00:00Z') });
    const bobs = await placeOrder(u.bob.id);

    expect((await press(ANN_CHAT, 'orders')).body.outcome).to.equal('orders');
    expect(sent.some((m) => m.method === 'answerCallbackQuery')).to.equal(true); // the button stops spinning
    const buttons = lastMessage(ANN_CHAT).reply_markup.inline_keyboard.map(([b]) => b);
    expect(buttons.map((b) => b.callback_data)).to.deep.equal([`order:${fresh.id}`, `order:${old.id}`]); // newest first, Bob's not there
    expect(buttons[1].text).to.equal('CB-1001 · on its way · $33.99');

    expect((await press(ANN_CHAT, `order:${fresh.id}`)).body.outcome).to.equal('order');
    const details = lastReply(ANN_CHAT);
    expect(details).to.include('Order CB-1002: waiting for payment').and.include('2 × Colombia Huila  $29.00').and.include('Total: $33.99');
    expect(details).to.include('Please pay by 12 Dec 2026, 21:00 UTC');
    expect(details).to.include(`http://localhost:3000/order?id=${fresh.id}`);

    expect((await press(ANN_CHAT, `order:${bobs.id}`)).body.outcome).to.equal('order-not-found');
    expect((await press(ANN_CHAT, 'order:not-an-id')).body.outcome).to.equal('order-not-found');
  });

  it('/order CB-1001 shows one of your orders, in any letter case', async () => {
    await linkAnn();
    await placeOrder(u.ann.id, { status: 'refunded', refundedCents: 3399 });
    await placeOrder(u.bob.id);
    expect((await write(ANN_CHAT, '/order cb-1001')).body.outcome).to.equal('order');
    expect(lastReply(ANN_CHAT)).to.include('Order CB-1001: refunded').and.include('Refunded: $33.99');
    expect((await write(ANN_CHAT, '/order CB-1002')).body.outcome).to.equal('order-not-found'); // Bob's
    expect((await write(ANN_CHAT, '/order')).body.outcome).to.equal('orders'); // no number: the list to pick from
  });

  it('just the order number in a linked chat opens the order', async () => {
    await linkAnn();
    await placeOrder(u.ann.id);
    for (const text of ['CB-1001', 'cb1001', 'cb 1001', '#1001', '1001']) {
      expect((await write(ANN_CHAT, text)).body.outcome, text).to.equal('order');
      expect(lastReply(ANN_CHAT)).to.include('Order CB-1001');
    }
    expect((await write(ANN_CHAT, '1002')).body.outcome).to.equal('order-not-found');
    expect(lastReply(ANN_CHAT)).to.include('You have no order CB-1002');
    expect((await write(ANN_CHAT, 'hello')).body.outcome).to.equal('message'); // not a number: a message to the shop
    expect((await write(BOB_CHAT, 'CB-1001')).body.outcome).to.equal('message'); // not linked: nothing private
    expect(lastReply(BOB_CHAT)).to.not.include('Order CB-1001');
  });

  it('with an https website the pages open from buttons', async () => {
    const appUrl = config.APP_URL;
    config.APP_URL = 'https://shop.example';
    try {
      await linkAnn();
      const order = await placeOrder(u.ann.id);
      await press(ANN_CHAT, `order:${order.id}`);
      expect(lastMessage(ANN_CHAT).reply_markup.inline_keyboard[0]).to.deep.equal([{ text: 'Open on the website', url: `https://shop.example/order?id=${order.id}` }]);
      expect(lastReply(ANN_CHAT)).to.not.include('https://');
    } finally {
      config.APP_URL = appUrl;
    }
  });

  // ---------- Login codes through Telegram ----------

  const askCode = (email, channel) => request(app).post('/api/v1/auth/otp').send({ email, channel });

  it('a login code can go to the linked Telegram chat; logging in with it does not prove the email', async () => {
    await linkAnn();
    const res = await askCode('ann@example.com', 'telegram');
    expect(res.status).to.equal(201);
    expect(res.body.message).to.equal(settings.message('otpCodeSentTelegram'));
    expect(mailer.outbox).to.have.length(0);
    const code = lastReply(ANN_CHAT).match(/\b(\d{6})\b/)[1];
    expect(lastReply(ANN_CHAT)).to.include('login code');

    const login = await request(app).post('/api/v1/auth/sessions').send({ email: 'ann@example.com', code });
    expect(login.status).to.equal(201);
    expect((await User.findById(u.ann.id)).emailVerifiedAt).to.equal(undefined);
  });

  it('without a linked chat (or an account) the answer is the same and nothing is sent', async () => {
    for (const email of ['bob@example.com', 'nobody@example.com']) {
      const res = await askCode(email, 'telegram');
      expect(res.status).to.equal(201);
      expect(res.body.message).to.equal(settings.message('otpCodeSentTelegram'));
    }
    expect(sent.filter((m) => m.method === 'sendMessage')).to.have.length(0);
    expect(mailer.outbox).to.have.length(0);
    expect(await OtpCodeCollection.countDocuments({ email: 'bob@example.com' })).to.equal(0); // a code nobody got is gone
  });

  it('a code sent to Telegram cannot link another chat (it does not prove the email)', async () => {
    await linkAnn();
    await write(BOB_CHAT, '/link');
    await write(BOB_CHAT, 'ann@example.com'); // an email code for Ann; Bob cannot read it
    await settings.update({ otp: { resendCooldownSeconds: 1 } });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await askCode('ann@example.com', 'telegram'); // replaces it with a Telegram code, in Ann's chat
      const code = lastReply(ANN_CHAT).match(/\b(\d{6})\b/)[1];
      expect((await write(BOB_CHAT, code)).body.outcome).to.equal('code-wrong');
      expect(await TelegramChatCollection.findOne({ chatId: BOB_CHAT }).lean()).to.not.have.property('user');
    } finally {
      await settings.reset();
    }
  });

  // ---------- Talking to the shop in Telegram ----------

  const staffToken = async () => {
    await new User({ email: 'mia@example.com', name: 'Mia', password: PASSWORD, role: 'manager' }).create();
    return (await request(app).post('/api/v1/auth/sessions').send({ email: 'mia@example.com', password: PASSWORD })).body.accessToken;
  };
  const asStaff = (token) => ({
    conversations: (query = '') => request(app).get(`/api/v1/conversations${query}`).set('Authorization', `Bearer ${token}`),
    messages: (conversation) => request(app).get(`/api/v1/messages?conversation=${conversation}`).set('Authorization', `Bearer ${token}`),
    answer: (body) => request(app).post('/api/v1/messages').set('Authorization', `Bearer ${token}`).send(body),
  });

  it('a chat that is not linked writes to the shop; staff answer and the answer comes back to the chat only', async () => {
    const staff = asStaff(await staffToken());
    expect((await write(BOB_CHAT, 'Do you ship to Lviv?', { username: 'bob_tg' })).body.outcome).to.equal('message');
    expect(lastReply(BOB_CHAT)).to.include('the shop has your message').and.include('/link');
    await write(BOB_CHAT, 'And how long does it take?', { username: 'bob_tg' });
    expect(repliesTo(BOB_CHAT)).to.have.length(1); // thanks once, not after every line

    const [conversation] = (await staff.conversations('?channel=telegram')).body.items;
    expect(conversation).to.include({ channel: 'telegram', status: 'open', unreadByStaff: 2, customer: null });
    expect(conversation.telegram).to.deep.equal({ name: 'Ann Tg', username: 'bob_tg', linked: false, blocked: false });
    expect((await staff.conversations('?channel=site')).body.total).to.equal(0);
    const thread = (await staff.messages(conversation.id)).body.items;
    expect(thread.map((m) => [m.text, m.channel, m.author.type, m.author.name])).to.deep.equal([
      ['And how long does it take?', 'telegram', 'customer', 'Ann Tg'],
      ['Do you ship to Lviv?', 'telegram', 'customer', 'Ann Tg'],
    ]);

    // An order cannot be mentioned: nobody knows whose chat this is.
    expect((await staff.answer({ conversation: conversation.id, text: 'Yes', order: u.bob.id })).status).to.equal(404);
    const answer = await staff.answer({ conversation: conversation.id, text: 'Yes, 1-2 days.' });
    expect(answer.status).to.equal(201);
    expect(answer.body).to.include({ channel: 'telegram', conversation: conversation.id });
    expect(answer.body.deliveries.map((d) => [d.channel, d.status])).to.deep.equal([['telegram', 'sent']]);
    expect(lastReply(BOB_CHAT)).to.equal('Mia from Copper Bean Coffee:\nYes, 1-2 days.\n');
    expect(mailer.outbox).to.have.length(0); // Telegram talks are not emailed
    expect((await staff.conversations('?channel=telegram')).body.items[0]).to.include({ status: 'answered', unreadByCustomer: 0, assigneeName: 'Mia' });

    // They write again after the answer: a new talk, thanked again.
    await write(BOB_CHAT, 'Thanks!');
    expect(repliesTo(BOB_CHAT).filter((r) => r.startsWith('Thanks, the shop'))).to.have.length(2);
  });

  it('linking the chat makes its conversation the account\'s; the account\'s website Messages stay separate', async () => {
    const staff = asStaff(await staffToken());
    await write(ANN_CHAT, 'Hi, a question about my order');
    const [before] = (await staff.conversations('?channel=telegram')).body.items;
    await staff.answer({ conversation: before.id, text: 'Sure, what is it?' });
    await linkAnn();

    const [after] = (await staff.conversations(`?customer=${u.ann.id}`)).body.items;
    expect(after.id).to.equal(before.id);
    expect(after.customer).to.include({ id: u.ann.id, name: 'Ann', email: 'ann@example.com' });
    expect(after.telegram.linked).to.equal(true);
    const thread = (await staff.messages(after.id)).body.items;
    expect(thread.every((m) => m.customer === u.ann.id)).to.equal(true);
    expect(thread.find((m) => m.author.type === 'customer').author.user).to.equal(u.ann.id);

    // Now a message from the linked chat is signed with the account name, and an order can be named.
    await write(ANN_CHAT, 'It is CB-1001, where is it?');
    const order = await placeOrder(u.ann.id);
    expect((await staff.answer({ conversation: after.id, text: 'On its way.', order: order.id })).status).to.equal(201);
    expect(lastReply(ANN_CHAT)).to.include('On its way.').and.include('About order CB-1001.');

    // Ann's account page shows only the website conversation: none yet.
    const annGet = (path) => request(app).get(path).set('Authorization', `Bearer ${t.ann}`);
    expect((await annGet('/api/v1/conversations')).body.total).to.equal(0);
    expect((await annGet('/api/v1/messages')).body.total).to.equal(0);
    expect((await annGet(`/api/v1/conversations/${after.id}`)).status).to.equal(404);
    // She writes on the website: a second conversation, emailed answers there.
    await request(app).post('/api/v1/messages').set('Authorization', `Bearer ${t.ann}`).send({ text: 'From the website' });
    const both = (await staff.conversations(`?customer=${u.ann.id}`)).body.items;
    expect(both.map((c) => c.channel).sort()).to.deep.equal(['site', 'telegram']);
    const site = both.find((c) => c.channel === 'site');
    // Answered on the website: emailed, and a copy to her linked chat that says to answer on the website.
    expect((await staff.answer({ conversation: site.id, text: 'Hello from the shop' })).body.deliveries.map((d) => d.channel)).to.deep.equal(['email', 'telegram']);
    expect(lastReply(ANN_CHAT)).to.include('New answer on the website').and.include('Hello from the shop');
    // Without a conversation, staff write to the website conversation, as before.
    expect((await staff.answer({ customer: u.ann.id, text: 'Another one' })).body.conversation).to.equal(site.id);

    // After /unlink the conversation keeps its customer and history, but orders are off: nobody
    // proves any more that the chat is Ann's. Plain answers still go.
    await write(ANN_CHAT, '/unlink');
    const unlinked = (await staff.conversations(`?channel=telegram&customer=${u.ann.id}`)).body.items[0];
    expect(unlinked).to.deep.include({ id: after.id, telegram: { name: 'Ann Tg', username: 'ann_tg', linked: false, blocked: false } });
    expect((await staff.answer({ conversation: after.id, text: 'About it', order: order.id })).status).to.equal(404);
    expect((await staff.answer({ conversation: after.id, text: 'Write to us any time.' })).status).to.equal(201);
    await linkAnn();
    expect((await staff.answer({ conversation: after.id, text: 'Linked again', order: order.id })).status).to.equal(201);
  });

  it('an answer to a chat that blocked the bot is marked failed; too many messages in an hour are refused', async () => {
    const staff = asStaff(await staffToken());
    await write(BOB_CHAT, 'Hello?');
    const [conversation] = (await staff.conversations('?channel=telegram')).body.items;
    refuse.add(BOB_CHAT);
    const answer = (await staff.answer({ conversation: conversation.id, text: 'Hi!' })).body;
    expect(answer.deliveries[0]).to.include({ channel: 'telegram', status: 'failed', error: 'They blocked the bot' });
    expect((await staff.conversations('?channel=telegram')).body.items[0].telegram.blocked).to.equal(true);

    refuse.clear();
    await settings.update({ telegram: { messagesPerHour: 2 } });
    try {
      expect((await write(BOB_CHAT, 'two')).body.outcome).to.equal('message');
      expect((await write(BOB_CHAT, 'three')).body.outcome).to.equal('too-many-messages');
      expect(lastReply(BOB_CHAT)).to.include('Please wait');
      expect((await staff.messages(conversation.id)).body.total).to.equal(3); // two from Bob's chat, one answer
    } finally {
      await settings.reset();
    }
  });
  // ---------- News in the linked chat ----------

  const adminUser = () => new User({ email: 'boss@example.com', name: 'Boss', password: PASSWORD, role: 'admin' }).create();
  const switchNews = (token, notifications) => request(app).patch('/api/v1/telegram/chat').set('Authorization', `Bearer ${token}`).send({ notifications });

  it('a linked chat hears when its order is paid, shipped, cancelled by the shop or refunded, with a button to see it', async () => {
    const admin = await adminUser();
    await linkAnn();
    const paid = await Order.findById((await placeOrder(u.ann.id)).id);
    const before = repliesTo(ANN_CHAT).length;

    await paid.update({ status: 'paid' }, { actor: admin });
    expect(lastReply(ANN_CHAT)).to.include('Order CB-1001 is paid');
    expect(lastMessage(ANN_CHAT).reply_markup.inline_keyboard[0]).to.deep.equal([{ text: 'Show order CB-1001', callback_data: `order:${paid.id}` }]);
    expect(lastReply(ANN_CHAT)).to.include(`http://localhost:3000/order?id=${paid.id}`); // locally the address is in the text
    await paid.update({ status: 'shipped' }, { actor: admin });
    expect(lastReply(ANN_CHAT)).to.equal(`Order CB-1001 is on its way.\nhttp://localhost:3000/order?id=${paid.id}`);
    await paid.update({ status: 'completed' }, { actor: admin });
    expect(repliesTo(ANN_CHAT)).to.have.length(before + 2); // nothing for "completed"

    const refunded = await Order.findById((await placeOrder(u.ann.id, { status: 'paid' })).id);
    await refunded.recordRefund({ amountCents: 1000, actor: admin, reason: 'a bag was torn' });
    expect(lastReply(ANN_CHAT)).to.include('We refunded $10.00 for order CB-1002: a bag was torn.');

    const byShop = await Order.findById((await placeOrder(u.ann.id)).id);
    await byShop.update({ status: 'cancelled', note: 'out of season' }, { actor: admin });
    expect(lastReply(ANN_CHAT)).to.include('Order CB-1003 was cancelled: out of season.');
    const noNote = await Order.findById((await placeOrder(u.ann.id)).id);
    await noNote.update({ status: 'cancelled' }, { actor: admin });
    expect(lastReply(ANN_CHAT)).to.include('The shop cancelled order CB-1004.');
    const own = await Order.findById((await placeOrder(u.ann.id)).id);
    const count = repliesTo(ANN_CHAT).length;
    await own.update({ status: 'cancelled' }, { actor: await User.findById(u.ann.id) });
    expect(repliesTo(ANN_CHAT)).to.have.length(count); // she cancelled it herself: no news

    const bobs = await Order.findById((await placeOrder(u.bob.id)).id);
    await bobs.update({ status: 'paid' }, { actor: admin }); // Bob has no chat: nothing goes anywhere
    expect(repliesTo(BOB_CHAT)).to.have.length(0);
  });

  it('news can be switched off on the account page; a blocked bot gets none', async () => {
    const admin = await adminUser();
    expect((await switchNews(t.ann, false)).status).to.equal(404); // no chat yet
    await linkAnn();
    expect((await myChat(t.ann)).body.notifications).to.equal(true);
    const off = await switchNews(t.ann, false);
    expect(off.status).to.equal(200);
    expect(off.body).to.include({ linked: true, notifications: false });
    expect((await switchNews(t.ann, 'no')).status).to.equal(400);

    const order = await Order.findById((await placeOrder(u.ann.id)).id);
    const count = repliesTo(ANN_CHAT).length;
    await order.update({ status: 'paid' }, { actor: admin });
    expect(repliesTo(ANN_CHAT)).to.have.length(count);

    expect((await switchNews(t.ann, true)).body.notifications).to.equal(true);
    await TelegramChatCollection.updateOne({ chatId: ANN_CHAT }, { $set: { blockedAt: new Date() } });
    await order.update({ status: 'shipped' }, { actor: admin });
    expect(repliesTo(ANN_CHAT)).to.have.length(count);
  });

  it('a staff answer on the website is copied to the linked chat, unless news are off', async () => {
    const staff = asStaff(await staffToken());
    await linkAnn();
    const answer = (await staff.answer({ customer: u.ann.id, text: 'Your beans are roasted.' })).body;
    expect(answer.deliveries.map((d) => [d.channel, d.status])).to.deep.equal([['email', 'sent'], ['telegram', 'sent']]);
    expect(lastReply(ANN_CHAT)).to.equal('New answer on the website from Mia from Copper Bean Coffee:\nYour beans are roasted.\n\nhttp://localhost:3000/messages');

    await switchNews(t.ann, false);
    const quiet = (await staff.answer({ customer: u.ann.id, text: 'And packed.' })).body;
    expect(quiet.deliveries.map((d) => d.channel)).to.deep.equal(['email']);
    expect(lastReply(ANN_CHAT)).to.not.include('And packed');

    // Her own message on the website is not copied anywhere.
    const res = await request(app).post('/api/v1/messages').set('Authorization', `Bearer ${t.ann}`).send({ text: 'Thanks!' });
    expect(res.body.deliveries ?? []).to.deep.equal([]);
  });
});
