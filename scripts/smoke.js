// npm run smoke: calls every API route, one after another, the way a client would, against a real
// server started for the run. Unlike npm test (in-memory MongoDB), this uses the real database server
// from .env, Atlas or local, but on a THROWAWAY database next to yours (<name>-smoke), which is seeded
// first and dropped at the end. Your data is never touched. Good to run before a deploy.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import { dropThrowaway, throwawayUri } from './lib/throwaway-db.js';

const PORT = 3998;
const BASE = `http://localhost:${PORT}`;
const ADMIN = { email: 'smoke-admin@copperbean.test', password: 'smoke admin password 1' };
const DEMO = { email: 'demo@copperbean.test', password: 'demo-password-123' };

const WEBHOOK_SECRET = 'whsec_smoke_check_only';

const throwaway = throwawayUri(process.env.MONGODB_URI, 'smoke');
const { uri, name: SMOKE_DB } = throwaway;

const env = {
  ...process.env,
  MONGODB_URI: uri,
  NODE_ENV: 'development',
  PORT: String(PORT),
  RUN_JOBS: 'false',
  // Never send real email from a check: the addresses are made up, and the check reads the login
  // codes from the server's terminal. An empty key means "not set" (config.js).
  RESEND_API_KEY: '',
  MAIL_FROM: '',
  // A webhook secret of the check's own, so it can sign events like Stripe does.
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  // Never write to the real Telegram either: no token (the bot then cannot send), but a bot name and
  // a webhook secret of the check's own, so links and the webhook can be checked.
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_BOT_USERNAME: 'SmokeCheckBot',
  TELEGRAM_WEBHOOK_SECRET: 'smoke-telegram-secret-0123456789',
  SEED_ADMIN_EMAIL: ADMIN.email,
  SEED_ADMIN_PASSWORD: ADMIN.password,
};

let failed = 0;
let passed = 0;
const check = (name, ok, extra = '') => {
  ok ? passed++ : failed++;
  console.log(`${ok ? '  ✔' : '  ✘'} ${name}${extra ? `  (${extra})` : ''}`);
};
const section = (name) => console.log(`\n${name}`);

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, headers: res.headers };
}
const expectStatus = async (name, want, method, path, opts) => {
  const res = await call(method, path, opts);
  check(`${method} ${path} → ${want}  ${name}`, res.status === want, res.status === want ? '' : `got ${res.status} ${JSON.stringify(res.body)?.slice(0, 160)}`);
  return res;
};

const run = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(out))));
  });

let server;
let serverLog = '';
const codeFor = (email) => {
  const blocks = serverLog.split('----- email -----').filter((b) => b.includes(`To: ${email}`));
  return blocks.at(-1)?.match(/login code is (\d{6})/)?.[1];
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // ---------- Prepare the throwaway database ----------
  console.log(`Throwaway database: ${SMOKE_DB}`);
  await dropThrowaway(throwaway); // start clean, if a previous run was interrupted
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  if (mongoose.connection.name !== SMOKE_DB) throw new Error('Connected to the wrong database; stopping.');
  // A bigger login limit than the default 10, so the run itself fits; the limit is tested at the end.
  await mongoose.connection.db.collection('settings').insertOne({ key: 'main', values: { rateLimits: { login: { max: 40 } } } });
  await mongoose.disconnect();

  console.log((await run(['scripts/seed.js'])).trim());

  server = spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 180 && !serverLog.includes('Server listening'); i++) await sleep(500);
  if (!serverLog.includes('Server listening')) throw new Error('The server did not start:\n' + serverLog);

  // ---------- System ----------
  section('System');
  await expectStatus('server is up', 200, 'GET', '/health');
  const spec = await expectStatus('API description', 200, 'GET', '/docs/openapi.json');
  check('the description lists every route', Object.values(spec.body.paths).reduce((n, m) => n + Object.keys(m).length, 0) === 61);
  const nope = await expectStatus('unknown route, JSON error', 404, 'GET', '/api/v1/nothing');
  check('error shape { error: { code, message } }', nope.body?.error?.code === 'not_found');

  // ---------- Registration and login ----------
  section('Registration and login');
  const newbie = { email: 'Smoke.Customer@Example.com', name: 'Smoke Customer', password: 'smoke customer pw' };
  const reg = await expectStatus('register', 201, 'POST', '/api/v1/users', { body: { ...newbie, role: 'admin' } });
  check('a registered user is always a customer, email lowercased', reg.body?.role === 'customer' && reg.body?.email === 'smoke.customer@example.com');
  check('no password hash in the answer', reg.body && !('passwordHash' in reg.body));
  await expectStatus('the same email again', 409, 'POST', '/api/v1/users', { body: newbie });
  await expectStatus('a short password', 400, 'POST', '/api/v1/users', { body: { ...newbie, email: 'x@example.com', password: 'short' } });

  let demo = (await expectStatus('demo customer logs in with a password', 201, 'POST', '/api/v1/auth/sessions', { body: DEMO })).body;
  check('the answer has both tokens and the user', !!(demo?.accessToken && demo?.refreshToken && demo?.user?.id));
  const wrong = await expectStatus('wrong password', 401, 'POST', '/api/v1/auth/sessions', { body: { ...DEMO, password: 'nope' } });
  const unknown = await expectStatus('unknown email', 401, 'POST', '/api/v1/auth/sessions', { body: { email: 'nobody@example.com', password: 'nope' } });
  check('wrong password and unknown email answer the same', JSON.stringify(wrong.body) === JSON.stringify(unknown.body));
  await expectStatus('a body that fits no way of logging in', 400, 'POST', '/api/v1/auth/sessions', { body: { code: '123456' } });

  section('Login by email code');
  await expectStatus('ask for a code', 201, 'POST', '/api/v1/auth/otp', { body: { email: DEMO.email } });
  await expectStatus('ask again within 60 s', 429, 'POST', '/api/v1/auth/otp', { body: { email: DEMO.email } });
  const code = codeFor(DEMO.email);
  check('the code was "emailed" (printed by the dev mailer)', !!code);
  await expectStatus('log in with the code', 201, 'POST', '/api/v1/auth/sessions', { body: { email: DEMO.email, code } });
  await expectStatus('the same code again', 401, 'POST', '/api/v1/auth/sessions', { body: { email: DEMO.email, code } });

  section('Tokens');
  const refreshed = await expectStatus('swap the refresh token for a new pair', 201, 'POST', '/api/v1/auth/sessions', { body: { refreshToken: demo.refreshToken } });
  await expectStatus('the old refresh token again (theft detection)', 401, 'POST', '/api/v1/auth/sessions', { body: { refreshToken: demo.refreshToken } });
  await expectStatus('...which also ended the newer token of that login', 401, 'POST', '/api/v1/auth/sessions', { body: { refreshToken: refreshed.body.refreshToken } });
  demo = (await call('POST', '/api/v1/auth/sessions', { body: DEMO })).body;

  // ---------- Profile ----------
  section('Profile');
  await expectStatus('my profile', 200, 'GET', '/api/v1/users/me', { token: demo.accessToken });
  await expectStatus('my profile without a token', 401, 'GET', '/api/v1/users/me');
  await expectStatus('a broken token', 401, 'GET', '/api/v1/users/me', { token: 'not-a-token' });
  const renamed = await expectStatus('change my name and phone', 200, 'PATCH', '/api/v1/users/me', { token: demo.accessToken, body: { name: 'Demo Buyer', phone: '+380 67 000 00 00', role: 'admin' } });
  check('the role sent along is ignored', renamed.body?.role === 'customer' && renamed.body?.name === 'Demo Buyer');
  await expectStatus('a new password without the current one', 400, 'PATCH', '/api/v1/users/me', { token: demo.accessToken, body: { password: 'brand new password' } });

  // ---------- Catalogue ----------
  section('Products and shipping (public)');
  const products = await expectStatus('products on sale', 200, 'GET', '/api/v1/products?limit=50');
  check('12 on sale (Kenya AA is hidden)', products.body?.total === 12);
  const search = await expectStatus('full-text search', 200, 'GET', '/api/v1/products?q=colombia');
  const found = search.body?.items?.map((p) => p.slug) ?? [];
  check('3 found: the two with Colombia in the name first, House Blend (only in its description) last', found.length === 3 && found.slice(0, 2).sort().join(',') === 'colombia-huila,decaf-colombia' && found[2] === 'copper-bean-house-blend', found.join(', '));
  const cheap = await expectStatus('cheapest tea first', 200, 'GET', '/api/v1/products?category=tea&sort=price_asc');
  check('Chamomile ($8.00) first', cheap.body?.items?.[0]?.slug === 'chamomile-flowers');
  await expectStatus('only in stock', 200, 'GET', '/api/v1/products?inStock=true');
  const bySlug = await expectStatus('one product by slug', 200, 'GET', '/api/v1/products/ethiopia-yirgacheffe');
  await expectStatus('the same product by id', 200, 'GET', `/api/v1/products/${bySlug.body.id}`);
  await expectStatus('a hidden product for a guest', 404, 'GET', '/api/v1/products/kenya-aa');
  await expectStatus('a bad filter', 400, 'GET', '/api/v1/products?sort=random');
  const ua = await expectStatus('shipping to Ukraine', 200, 'GET', '/api/v1/shipping-methods?country=UA');
  check('Standard and Express', ua.body?.items?.map((m) => m.name).join(',') === 'Standard,Express');
  const standard = ua.body.items[0];
  const us = (await call('GET', '/api/v1/shipping-methods?country=US')).body.items[0];

  // ---------- Addresses ----------
  section('Addresses');
  const home = (await expectStatus('save an address', 201, 'POST', '/api/v1/addresses', { token: demo.accessToken, body: { label: 'Home', name: 'Demo Buyer', phone: '+380 67 000 00 00', line1: '1 Khreshchatyk St', city: 'Kyiv', postalCode: '01001', country: 'ua' } })).body;
  check('country tidied to UA', home?.country === 'UA');
  const abroad = (await call('POST', '/api/v1/addresses', { token: demo.accessToken, body: { name: 'Demo Buyer', phone: '+1 512 555 0100', line1: '1 Congress Ave', city: 'Austin', postalCode: '73301', country: 'US' } })).body;
  await expectStatus('my addresses', 200, 'GET', '/api/v1/addresses', { token: demo.accessToken });
  await expectStatus('change an address', 200, 'PATCH', `/api/v1/addresses/${abroad.id}`, { token: demo.accessToken, body: { line2: 'Suite 100' } });
  await expectStatus('a bad country code', 400, 'POST', '/api/v1/addresses', { token: demo.accessToken, body: { name: 'x', phone: '+380 67 000 00 00', line1: 'x', city: 'x', postalCode: '1', country: 'Ukraine' } });

  // ---------- Orders ----------
  section('Orders (customer)');
  const order = (await expectStatus('place an order', 201, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: bySlug.body.id, quantity: 2 }], addressId: home.id, shippingMethodId: standard.id, unitPriceCents: 1 } })).body;
  check('number CB-1001, price from the database, $4.99 delivery', order?.number === 'CB-1001' && order?.subtotalCents === 2900 && order?.shipping?.priceCents === 499 && order?.totalCents === 3399);
  const afterOrder = (await call('GET', '/api/v1/products/ethiopia-yirgacheffe')).body;
  check('stock went from 40 to 38', afterOrder.stock === 38);
  const grinder = (await call('GET', '/api/v1/products/hand-burr-grinder')).body;
  const free = (await expectStatus('an order over $50', 201, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: grinder.id, quantity: 1 }], addressId: home.id, shippingMethodId: standard.id } })).body;
  check('free delivery from $50', free?.shipping?.priceCents === 0 && free?.number === 'CB-1002');
  await expectStatus('Standard to the US address', 400, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: grinder.id, quantity: 1 }], addressId: abroad.id, shippingMethodId: standard.id } });
  await expectStatus('International to the US address', 201, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: grinder.id, quantity: 1 }], addressId: abroad.id, shippingMethodId: us.id } });
  await expectStatus('more than in stock', 409, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: grinder.id, quantity: 99 }], addressId: home.id, shippingMethodId: standard.id } });
  const chamomile = (await call('GET', '/api/v1/products/chamomile-flowers')).body;
  await expectStatus('a sold-out product', 409, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: chamomile.id, quantity: 1 }], addressId: home.id, shippingMethodId: standard.id } });
  await expectStatus('the same product twice', 400, 'POST', '/api/v1/orders', { token: demo.accessToken, body: { items: [{ product: grinder.id, quantity: 1 }, { product: grinder.id, quantity: 1 }], addressId: home.id, shippingMethodId: standard.id } });
  const mine = await expectStatus('my orders', 200, 'GET', '/api/v1/orders', { token: demo.accessToken });
  check('three orders, newest first', mine.body?.total === 3 && mine.body.items[0].number === 'CB-1003');
  await expectStatus('one of my orders', 200, 'GET', `/api/v1/orders/${order.id}`, { token: demo.accessToken });
  await expectStatus('mark my own order paid', 403, 'PATCH', `/api/v1/orders/${order.id}`, { token: demo.accessToken, body: { status: 'paid' } });
  const cancelled = await expectStatus('cancel my unpaid order', 200, 'PATCH', `/api/v1/orders/${free.id}`, { token: demo.accessToken, body: { status: 'cancelled', note: 'Changed my mind' } });
  check('history has the cancel', cancelled.body?.statusHistory?.at(-1)?.status === 'cancelled');
  const grinderNow = (await call('GET', '/api/v1/products/hand-burr-grinder')).body;
  check('the grinder went back on the shelf (12 - 2 + 1 = 11)', grinderNow.stock === 11);

  // ---------- Guest orders and saved cards ----------
  section('Guest orders and saved cards');
  const tea = products.body.items.find((p) => p.category === 'tea' && p.stock > 0);
  const guestAddress = { name: 'Gina Guest', phone: '+380 67 765 43 21', line1: '5 Sadova St', city: 'Lviv', postalCode: '79000', country: 'UA' };
  const guest = (await expectStatus('a guest orders with email and address', 201, 'POST', '/api/v1/orders', { body: { items: [{ product: tea.id, quantity: 1 }], email: 'gina@guest.test', address: guestAddress, shippingMethodId: standard.id } })).body;
  check('the answer carries the guest token; the order belongs to a new guest customer', typeof guest?.guestToken === 'string' && typeof guest.customer === 'string');
  await expectStatus('a password registration with the guest email is refused', 409, 'POST', '/api/v1/users', { body: { email: 'gina@guest.test', name: 'Gina', password: 'some password 1' } });
  await expectStatus('the guest link opens it', 200, 'GET', `/api/v1/orders/${guest.id}`, { headers: { 'x-order-token': guest.guestToken } });
  await expectStatus('a wrong token', 404, 'GET', `/api/v1/orders/${guest.id}`, { headers: { 'x-order-token': 'wrong' } });
  await expectStatus('no token, no login', 401, 'GET', `/api/v1/orders/${guest.id}`);
  await expectStatus('a guest with a saved address id', 401, 'POST', '/api/v1/orders', { body: { items: [{ product: tea.id, quantity: 1 }], addressId: home.id, shippingMethodId: standard.id } });
  const cards = await expectStatus('my saved cards', 200, 'GET', '/api/v1/cards', { token: demo.accessToken });
  check('none saved yet', Array.isArray(cards.body?.items) && cards.body.items.length === 0);
  await expectStatus('forget a card I do not have', 404, 'DELETE', '/api/v1/cards/pm_unknown', { token: demo.accessToken });
  await expectStatus('cards need a login', 401, 'GET', '/api/v1/cards');

  // ---------- Staff ----------
  section('Staff');
  const admin = (await expectStatus('admin logs in', 201, 'POST', '/api/v1/auth/sessions', { body: ADMIN })).body;
  const mgrBody = { email: 'smoke-manager@copperbean.test', name: 'Smoke Manager', password: 'smoke manager pw', role: 'manager' };
  await expectStatus('a customer cannot create staff', 403, 'POST', '/api/v1/staff', { token: demo.accessToken, body: mgrBody });
  const manager = (await expectStatus('admin creates a manager', 201, 'POST', '/api/v1/staff', { token: admin.accessToken, body: mgrBody })).body;
  const mgr = (await expectStatus('the manager logs in', 201, 'POST', '/api/v1/auth/sessions', { body: { email: mgrBody.email, password: mgrBody.password } })).body;

  await expectStatus('a manager cannot mark paid', 403, 'PATCH', `/api/v1/orders/${order.id}`, { token: mgr.accessToken, body: { status: 'paid' } });
  await expectStatus('admin marks it paid', 200, 'PATCH', `/api/v1/orders/${order.id}`, { token: admin.accessToken, body: { status: 'paid', note: 'Bank transfer' } });
  await expectStatus('a paid order cannot be cancelled', 409, 'PATCH', `/api/v1/orders/${order.id}`, { token: demo.accessToken, body: { status: 'cancelled' } });
  await expectStatus('the manager ships it', 200, 'PATCH', `/api/v1/orders/${order.id}`, { token: mgr.accessToken, body: { status: 'shipped' } });
  const done = await expectStatus('...and completes it', 200, 'PATCH', `/api/v1/orders/${order.id}`, { token: mgr.accessToken, body: { status: 'completed' } });
  check('history: pending, paid, shipped, completed', done.body?.statusHistory?.map((h) => h.status).join(',') === 'pending_payment,paid,shipped,completed');
  const all = await expectStatus('staff see all orders', 200, 'GET', '/api/v1/orders?status=completed', { token: mgr.accessToken });
  check('one completed order', all.body?.total === 1);

  section('CRM: customers');
  const customers = await expectStatus('customers with stats', 200, 'GET', '/api/v1/customers?sort=spent', { token: mgr.accessToken });
  const top = customers.body?.items?.[0];
  check('demo customer on top: 3 orders, $33.99 spent', top?.email === DEMO.email && top?.stats?.orders === 3 && top?.stats?.spentCents === 3399);
  const card = await expectStatus("a customer's card", 200, 'GET', `/api/v1/customers/${demo.user.id}`, { token: mgr.accessToken });
  check('card has recent orders and addresses', card.body?.recentOrders?.length === 3 && card.body?.addresses?.length === 2);
  await expectStatus('a customer cannot open the CRM', 403, 'GET', '/api/v1/customers', { token: demo.accessToken });
  check('card has money detail, purchases and a timeline', card.body?.stats?.paidOrders >= 1 && card.body?.purchases?.length >= 1 && card.body?.timeline?.length >= 1);

  section('CRM: notes');
  const note = await expectStatus('the manager writes a note', 201, 'POST', '/api/v1/notes', { token: mgr.accessToken, body: { customer: demo.user.id, text: 'Prefers light roasts' } });
  await expectStatus('pins it', 200, 'PATCH', `/api/v1/notes/${note.body?.id}`, { token: mgr.accessToken, body: { pinned: true } });
  const notes = await expectStatus("the customer's notes", 200, 'GET', `/api/v1/notes?customer=${demo.user.id}`, { token: mgr.accessToken });
  check('one pinned note by the manager', notes.body?.total === 1 && notes.body.items[0].pinned === true && notes.body.items[0].authorName === mgr.user?.name);
  await expectStatus('a customer cannot read notes', 403, 'GET', `/api/v1/notes?customer=${demo.user.id}`, { token: demo.accessToken });
  await expectStatus('the admin edits it', 200, 'PATCH', `/api/v1/notes/${note.body?.id}`, { token: admin.accessToken, body: { text: 'Prefers light roasts, no decaf' } });
  await expectStatus('and deletes it', 204, 'DELETE', `/api/v1/notes/${note.body?.id}`, { token: admin.accessToken });

  section('CRM: conversations');
  const asked = await expectStatus('the customer writes to the shop', 201, 'POST', '/api/v1/messages', { token: demo.accessToken, body: { text: 'Do you have decaf?', order: order.id } });
  check('signed by the customer, about the order', asked.body?.author?.type === 'customer' && asked.body?.orderNumber === order.number);
  const inbox = await expectStatus('the inbox: waiting for us', 200, 'GET', '/api/v1/conversations?status=open', { token: mgr.accessToken });
  const thread = inbox.body?.items?.[0];
  check('one open conversation with the customer, unread', inbox.body?.total === 1 && thread?.customer?.id === demo.user.id && thread?.unreadByStaff === 1);
  const answer = await expectStatus('the manager answers', 201, 'POST', '/api/v1/messages', { token: mgr.accessToken, body: { customer: demo.user.id, text: 'Yes, Colombia decaf' } });
  check('signed by the manager, emailed', answer.body?.author?.type === 'staff' && answer.body?.deliveries?.[0]?.channel === 'email');
  await expectStatus('the manager reads it', 200, 'GET', `/api/v1/messages?conversation=${thread?.id}`, { token: mgr.accessToken });
  const head = await expectStatus('the customer opens the conversation', 200, 'GET', `/api/v1/conversations/${thread?.id}`, { token: demo.accessToken });
  check('answered, taken by the manager, one unread for the customer', head.body?.status === 'answered' && head.body?.assignee === manager.id && head.body?.unreadByCustomer === 1);
  await expectStatus('and marks it read', 200, 'PATCH', `/api/v1/conversations/${thread?.id}`, { token: demo.accessToken, body: { read: true } });
  await expectStatus('a customer cannot close it', 403, 'PATCH', `/api/v1/conversations/${thread?.id}`, { token: demo.accessToken, body: { status: 'closed' } });
  await expectStatus('the manager closes it', 200, 'PATCH', `/api/v1/conversations/${thread?.id}`, { token: mgr.accessToken, body: { status: 'closed' } });
  const myMessages = await expectStatus("the customer's messages", 200, 'GET', '/api/v1/messages', { token: demo.accessToken });
  check('both messages, newest first, no delivery details', myMessages.body?.items?.map((m) => m.text).join('|') === 'Yes, Colombia decaf|Do you have decaf?' && !('deliveries' in (myMessages.body?.items?.[0] ?? {})));

  section('Refunds');
  const money = await expectStatus("the order's transactions", 200, 'GET', `/api/v1/transactions?order=${order.id}`, { token: admin.accessToken });
  const manualPayment = money.body?.items?.find((tx) => tx.type === 'payment');
  check('marking paid by hand recorded a payment of $33.99', manualPayment?.status === 'succeeded' && manualPayment?.amountCents === 3399);
  await expectStatus('a manager cannot refund', 403, 'POST', '/api/v1/refunds', { token: mgr.accessToken, body: { paymentId: manualPayment?.id } });
  const part = await expectStatus('admin refunds $10 of it', 201, 'POST', '/api/v1/refunds', { token: admin.accessToken, body: { paymentId: manualPayment?.id, amountCents: 1000, reason: 'One bag arrived torn' } });
  check('a manual refund is done at once', part.body?.status === 'succeeded');
  await expectStatus('more than is left is refused', 409, 'POST', '/api/v1/refunds', { token: admin.accessToken, body: { paymentId: manualPayment?.id, amountCents: 5000 } });
  const afterPart = await expectStatus('the order after a part refund', 200, 'GET', `/api/v1/orders/${order.id}`, { token: admin.accessToken });
  check('still completed, the part is in the history', afterPart.body?.status === 'completed' && afterPart.body?.refundedCents === 1000 && afterPart.body?.statusHistory?.at(-1)?.note === 'Refunded $10.00: One bag arrived torn');
  const spentNow = await expectStatus("the customer's card again", 200, 'GET', `/api/v1/customers/${demo.user.id}`, { token: mgr.accessToken });
  check('spent is less the refund: $23.99', spentNow.body?.stats?.spentCents === 2399);

  section('Reports');
  const report = await expectStatus('a manager opens the sales report', 200, 'GET', '/api/v1/reports/sales', { token: mgr.accessToken });
  const totals = report.body?.totals;
  check('today counts the $33.99 paid by hand and the $10 refund', totals?.paymentsCents >= 3399 && totals?.refundsCents === 1000 && totals?.netCents === totals?.paymentsCents - totals?.refundsCents);
  check('30 days up to the end of this hour by default, in UTC hours', Date.parse(report.body?.to) - Date.parse(report.body?.from) === 30 * 86_400_000 && report.body?.hours?.every((row) => row.at.endsWith(':00:00.000Z')));
  await expectStatus('a period that ends before it starts', 400, 'GET', '/api/v1/reports/sales?from=2026-02-10T00:00:00Z&to=2026-02-01T00:00:00Z', { token: mgr.accessToken });
  await expectStatus('a customer cannot see reports', 403, 'GET', '/api/v1/reports/sales', { token: demo.accessToken });

  section('Settings (admin)');
  const described = await expectStatus('the admin reads the settings', 200, 'GET', '/api/v1/settings', { token: admin.accessToken });
  check('values, defaults, changes and a line per section', described.body?.values?.orders?.numberPrefix === 'CB-' && Object.keys(described.body?.about ?? {}).length === Object.keys(described.body?.defaults ?? {}).length);
  await expectStatus('a manager cannot', 403, 'GET', '/api/v1/settings', { token: mgr.accessToken });
  const changed = await expectStatus('the admin changes a limit', 200, 'PATCH', '/api/v1/settings', { token: admin.accessToken, body: { addresses: { maxPerUser: 7 } } });
  check('the change is listed', changed.body?.changed?.addresses?.maxPerUser === 7);
  await expectStatus('a text with an unknown placeholder', 400, 'PATCH', '/api/v1/settings', { token: admin.accessToken, body: { messages: { notEnoughStock: 'No {nmae}' } } });
  await expectStatus('an unknown setting', 400, 'PATCH', '/api/v1/settings', { token: admin.accessToken, body: { otp: { ttl: 5 } } });
  const back = await expectStatus('back to the default', 200, 'PATCH', '/api/v1/settings', { token: admin.accessToken, body: { addresses: null } });
  check('addresses are not changed any more (the login limit smoke itself raised stays)', back.body?.changed?.addresses === undefined && back.body?.changed?.rateLimits?.login?.max === 40);

  section('Products and shipping (staff)');
  const added = (await expectStatus('add a product', 201, 'POST', '/api/v1/products', { token: mgr.accessToken, body: { name: 'Smoke Roast', category: 'coffee', priceCents: 999, stock: 3 } })).body;
  check('slug made from the name', added?.slug === 'smoke-roast');
  await expectStatus('change it by slug', 200, 'PATCH', '/api/v1/products/smoke-roast', { token: mgr.accessToken, body: { priceCents: 1099 } });
  await expectStatus('a price in fractions of a cent', 400, 'PATCH', '/api/v1/products/smoke-roast', { token: mgr.accessToken, body: { priceCents: 10.5 } });
  await expectStatus('take it off sale', 204, 'DELETE', `/api/v1/products/${added.id}`, { token: mgr.accessToken });
  await expectStatus('...gone for guests', 404, 'GET', '/api/v1/products/smoke-roast');
  await expectStatus('...still there for staff', 200, 'GET', '/api/v1/products/smoke-roast', { token: mgr.accessToken });
  await expectStatus('a customer cannot add products', 403, 'POST', '/api/v1/products', { token: demo.accessToken, body: { name: 'x', category: 'tea', priceCents: 1 } });
  const pigeon = (await expectStatus('add a shipping method', 201, 'POST', '/api/v1/shipping-methods', { token: mgr.accessToken, body: { name: 'Pigeon', priceCents: 100, countries: ['ua'] } })).body;
  await expectStatus('change it', 200, 'PATCH', `/api/v1/shipping-methods/${pigeon.id}`, { token: mgr.accessToken, body: { freeOverCents: 1000 } });
  await expectStatus('stop offering it', 204, 'DELETE', `/api/v1/shipping-methods/${pigeon.id}`, { token: mgr.accessToken });

  section('Users (admin)');
  await expectStatus('a manager cannot list users', 403, 'GET', '/api/v1/users', { token: mgr.accessToken });
  const users = await expectStatus('admin lists users', 200, 'GET', '/api/v1/users?role=customer', { token: admin.accessToken });
  check('three customers: two accounts and the guest', users.body?.total === 3);
  await expectStatus('admin reads one user', 200, 'GET', `/api/v1/users/${manager.id}`, { token: admin.accessToken });
  await expectStatus('admin renames the manager', 200, 'PATCH', `/api/v1/users/${manager.id}`, { token: admin.accessToken, body: { name: 'Renamed Manager' } });
  await expectStatus('admin cannot change own role', 403, 'PATCH', `/api/v1/users/${admin.user.id}`, { token: admin.accessToken, body: { role: 'manager' } });
  await expectStatus('admin cannot delete themselves', 403, 'DELETE', `/api/v1/users/${admin.user.id}`, { token: admin.accessToken });

  // ---------- Protection ----------
  section('Protection');
  const victim = { email: newbie.email.toLowerCase(), password: newbie.password };
  for (let i = 0; i < 5; i++) await call('POST', '/api/v1/auth/sessions', { body: { email: victim.email, password: 'wrong guess' } });
  const locked = await expectStatus('5 wrong passwords lock password login, even the right one', 429, 'POST', '/api/v1/auth/sessions', { body: victim });
  check('the lock says how long, in Retry-After (about 15 minutes)', Number(locked.headers.get('retry-after')) > 14 * 60);
  await expectStatus('...but a code from email still works', 201, 'POST', '/api/v1/auth/otp', { body: { email: victim.email } });
  await expectStatus('...and logs in', 201, 'POST', '/api/v1/auth/sessions', { body: { email: victim.email, code: codeFor(victim.email) } });
  await expectStatus('...which lifts the lock', 201, 'POST', '/api/v1/auth/sessions', { body: victim });

  // ---------- Telegram ----------
  section('Telegram');
  const tgChat = await expectStatus('my Telegram chat', 200, 'GET', '/api/v1/telegram/chat', { token: demo.accessToken });
  check('not linked yet, and the page learns the bot name', tgChat.body?.linked === false && tgChat.body?.bot === 'SmokeCheckBot');
  const tgLink = await expectStatus('a one-time link to the bot', 201, 'POST', '/api/v1/telegram/links', { token: demo.accessToken });
  check('the link opens the bot with a token', /^https:\/\/t\.me\/SmokeCheckBot\?start=[\w-]{32}$/.test(tgLink.body?.url ?? ''));
  await expectStatus('the webhook without the secret', 401, 'POST', '/api/v1/telegram/webhook', { body: { update_id: 1 } });
  const tgHeaders = { 'x-telegram-bot-api-secret-token': env.TELEGRAM_WEBHOOK_SECRET };
  const tgUpdate = (id, text) => ({ update_id: id, message: { message_id: id, date: 0, text, chat: { id: 777001, type: 'private' }, from: { id: 777001, first_name: 'Smoke' } } });
  const started = await expectStatus('/start with the link token', 200, 'POST', '/api/v1/telegram/webhook', { headers: tgHeaders, body: tgUpdate(1, `/start ${new URL(tgLink.body?.url ?? 'http://x').searchParams.get('start')}`) });
  check('the chat is linked to the account', started.body?.outcome === 'linked-by-link' && (await call('GET', '/api/v1/telegram/chat', { token: demo.accessToken })).body?.linked === true);
  check('the same update again is a duplicate', (await call('POST', '/api/v1/telegram/webhook', { headers: tgHeaders, body: tgUpdate(1, '/help') })).body?.outcome === 'duplicate');
  const tgOutcome = async (update) => (await call('POST', '/api/v1/telegram/webhook', { headers: tgHeaders, body: update })).body?.outcome;
  check('/orders lists the orders', (await tgOutcome(tgUpdate(2, '/orders'))) === 'orders');
  check('/order <number> shows one order', (await tgOutcome(tgUpdate(3, `/order ${order.number}`))) === 'order');
  check('/order with a number that is not theirs', (await tgOutcome(tgUpdate(4, '/order CB-999999'))) === 'order-not-found');
  const press = { update_id: 5, callback_query: { id: 'cb5', data: `order:${order.id}`, from: { id: 777001, first_name: 'Smoke' }, message: { message_id: 5, date: 0, chat: { id: 777001, type: 'private' } } } };
  check('pressing an order button shows that order', (await tgOutcome(press)) === 'order');
  check('plain text goes to the shop as a message', (await tgOutcome(tgUpdate(6, 'Do you have decaf?'))) === 'message');
  const tgInbox = await expectStatus('the inbox has the Telegram conversation', 200, 'GET', '/api/v1/conversations?channel=telegram', { token: admin.accessToken });
  const tgConversation = tgInbox.body?.items?.[0];
  check('it is the linked customer\'s, in the Telegram channel', tgConversation?.channel === 'telegram' && tgConversation?.customer?.id === demo.user.id && tgConversation?.telegram?.linked === true);
  const tgAnswer = await expectStatus('staff answer in that conversation', 201, 'POST', '/api/v1/messages', { token: admin.accessToken, body: { conversation: tgConversation?.id, text: 'Yes, Colombia decaf.' } });
  // The check server has no bot token, so Telegram cannot carry it: written down as failed, the message stays.
  check('the answer goes to Telegram only (failed here: no bot token)', tgAnswer.body?.deliveries?.length === 1 && tgAnswer.body.deliveries[0].channel === 'telegram' && tgAnswer.body.deliveries[0].status === 'failed');
  check('the customer\'s website Messages do not show the Telegram talk', !(await call('GET', '/api/v1/messages', { token: demo.accessToken })).body?.items?.some((m) => m.channel === 'telegram'));
  const tgCode = await expectStatus('a login code through Telegram', 201, 'POST', '/api/v1/auth/otp', { body: { email: 'nobody-tg@copperbean.test', channel: 'telegram' } });
  check('the answer speaks of Telegram and reveals nothing', /Telegram/.test(tgCode.body?.message ?? ''));
  await expectStatus('an unknown channel', 400, 'POST', '/api/v1/auth/otp', { body: { email: 'nobody-tg@copperbean.test', channel: 'sms' } });
  const siteAnswer = await expectStatus('staff answer on the website', 201, 'POST', '/api/v1/messages', { token: admin.accessToken, body: { customer: demo.user.id, text: 'Also on the website.' } });
  check('it is emailed and copied to the linked chat (failed here: no bot token)', siteAnswer.body?.deliveries?.map((d) => d.channel).join() === 'email,telegram');
  const newsOff = await expectStatus('switch news in Telegram off', 200, 'PATCH', '/api/v1/telegram/chat', { token: demo.accessToken, body: { notifications: false } });
  check('news are off', newsOff.body?.notifications === false);
  check('a website answer is then only emailed', (await call('POST', '/api/v1/messages', { token: admin.accessToken, body: { customer: demo.user.id, text: 'Quiet now.' } })).body?.deliveries?.map((d) => d.channel).join() === 'email');
  await expectStatus('the switch takes only true or false', 400, 'PATCH', '/api/v1/telegram/chat', { token: demo.accessToken, body: { notifications: 'off' } });
  await expectStatus('unlink from the account page', 204, 'DELETE', '/api/v1/telegram/chat', { token: demo.accessToken });
  await expectStatus('no chat, nothing to switch', 404, 'PATCH', '/api/v1/telegram/chat', { token: demo.accessToken, body: { notifications: true } });

  // ---------- Leaving ----------
  section('Logout and deletion');
  await expectStatus('log out', 204, 'DELETE', '/api/v1/auth/sessions', { body: { refreshToken: mgr.refreshToken } });
  await expectStatus('the logged-out refresh token is dead', 401, 'POST', '/api/v1/auth/sessions', { body: { refreshToken: mgr.refreshToken } });
  await expectStatus('delete the manager (no orders: gone completely)', 204, 'DELETE', `/api/v1/users/${manager.id}`, { token: admin.accessToken });
  await expectStatus('...really gone', 404, 'GET', `/api/v1/users/${manager.id}`, { token: admin.accessToken });
  await expectStatus('delete the demo customer (has orders: data wiped)', 204, 'DELETE', `/api/v1/users/${demo.user.id}`, { token: admin.accessToken });
  const wiped = await expectStatus('...the record stays for the orders', 200, 'GET', `/api/v1/users/${demo.user.id}`, { token: admin.accessToken });
  check('name and email wiped', wiped.body?.name === 'Deleted user' && wiped.body?.email?.endsWith('@deleted.invalid'));
  await expectStatus('...the old token stops working', 401, 'GET', '/api/v1/users/me', { token: demo.accessToken });
  await expectStatus('...the order is still there', 200, 'GET', `/api/v1/orders/${order.id}`, { token: admin.accessToken });

  // ---------- Stripe webhook ----------
  section('Stripe webhook');
  const event = JSON.stringify({ id: 'evt_smoke_1', object: 'event', type: 'checkout.session.completed', data: { object: { id: 'cs_not_ours', payment_status: 'paid' } } });
  const postEvent = (signature, body = event) =>
    fetch(`${BASE}/api/v1/stripe/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(signature ? { 'Stripe-Signature': signature } : {}) }, body });
  const signed = await postEvent(Stripe.webhooks.generateTestHeaderString({ payload: event, secret: WEBHOOK_SECRET }));
  const signedBody = await signed.json();
  check('a signed event is accepted (about a page that is not ours: nothing changes)', signed.status === 200 && signedBody.outcome === 'unknown', `${signed.status} ${signedBody.outcome}`);
  check('no signature: 400', (await postEvent(null)).status === 400);
  check('signed with another secret: 400', (await postEvent(Stripe.webhooks.generateTestHeaderString({ payload: event, secret: 'whsec_other' }))).status === 400);

  // ---------- Rate limit ----------
  section('Rate limit per IP');
  let limited;
  for (let i = 0; i < 50 && !limited; i++) {
    const res = await call('POST', '/api/v1/auth/sessions', { body: { email: `nobody${i}@example.com`, password: 'x' } }); // a new email each time: the per-email lock must not kick in first
    if (res.status === 429) limited = res;
  }
  check('too many logins from one IP get 429 with Retry-After', !!limited && Number(limited.headers.get('retry-after')) > 0);
} catch (err) {
  failed++;
  console.log('\n  ✘ the run stopped: ' + err.message);
} finally {
  server?.kill();
  try {
    await dropThrowaway(throwaway);
    console.log(`\nThe throwaway database "${SMOKE_DB}" was dropped.`);
  } catch (err) {
    console.log(`\nCould not drop "${SMOKE_DB}": ${err.message}`);
  }
  const errors = serverLog.split('\n').filter((l) => /Unhandled error|Error:/.test(l));
  if (errors.length) console.log('\nServer errors in the log:\n' + errors.slice(0, 10).join('\n'));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
