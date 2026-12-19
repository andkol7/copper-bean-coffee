// npm run check:ui: clicks through the website in a real browser (Edge or Chrome, headless, driven by
// Puppeteer), the way a visitor would: shop, login, address, cart, order, cancel, staff actions, email
// code, registration, token renewal, and two safety checks. Like npm run smoke it uses the database
// server from .env on a THROWAWAY database (<name>-ui-check), seeded first and dropped at the end.
// The browser is found in the usual places; set BROWSER_PATH to use another one.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { dropThrowaway, throwawayUri } from './lib/throwaway-db.js';

const PROJECT = fileURLToPath(new URL('..', import.meta.url));
const throwaway = throwawayUri(process.env.MONGODB_URI, 'ui-check');
const { uri: URI, name: DB } = throwaway;
const PORT = 3996;
const BASE = `http://localhost:${PORT}`;
const ADMIN = { email: 'ui-admin@copperbean.test', password: 'ui admin password 1' };
const DEMO = { email: 'demo@copperbean.test', password: 'demo-password-123' };
const BROWSER = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));
if (!BROWSER) {
  console.error('No Edge or Chrome found. Set BROWSER_PATH to a Chromium-based browser.');
  process.exit(1);
}

const env = { ...process.env, MONGODB_URI: URI, NODE_ENV: 'development', PORT: String(PORT), RUN_JOBS: 'false',
  // Never send real email from a check: the addresses are made up, and the check reads the login
  // codes from the server's terminal. An empty key means "not set" (config.js).
  RESEND_API_KEY: '',
  // Nor to the real Telegram: no token, a made-up bot name.
  TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_USERNAME: 'UiCheckBot', TELEGRAM_WEBHOOK_SECRET: 'ui-check-telegram-secret-0123',
  MAIL_FROM: '', SEED_ADMIN_EMAIL: ADMIN.email, SEED_ADMIN_PASSWORD: ADMIN.password, JWT_SECRET: 'ui-check-secret-'.padEnd(40, 'x') };

let passed = 0;
let failed = 0;
const check = (name, ok, extra = '') => {
  ok ? passed++ : failed++;
  console.log(`${ok ? '  ✔' : '  ✘'} ${name}${extra ? `  (${extra})` : ''}`);
};
const section = (name) => console.log(`\n${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const node = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: PROJECT, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(out))));
  });

let server;
let serverLog = '';
let browser;
const browserErrors = [];

const codeFor = (email) => serverLog.split('----- email -----').filter((b) => b.includes(`To: ${email}`)).at(-1)?.match(/login code is (\d{6})/)?.[1];

try {
  console.log(`Throwaway database: ${DB}`);
  await dropThrowaway(throwaway); // start clean, if a previous run was interrupted
  console.log((await node(['scripts/seed.js'])).trim());

  server = spawn(process.execPath, ['src/server.js'], { cwd: PROJECT, env });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 180 && !serverLog.includes('Server listening'); i++) await sleep(500);

  browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-first-run'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on('pageerror', (err) => browserErrors.push(`page error: ${err.message}`));
  // Two refusals are made on purpose and the browser logs them: a wrong password (401) and an email
  // template with a typo in a placeholder (400). Anything else in the console is a real problem.
  page.on('console', (msg) => msg.type() === 'error' && !/status of 40[01]/.test(msg.text()) && browserErrors.push(`console: ${msg.text()}`));
  page.on('dialog', (dialog) => dialog.accept()); // "Cancel this order?" -> OK

  const text = () => page.$eval('main', (m) => m.innerText);
  const header = () => page.$eval('#site-header', (m) => m.innerText);
  const go = async (path) => {
    await page.goto(BASE + path, { waitUntil: 'networkidle0' });
  };
  const waitText = (needle, timeout = 8000) => page.waitForFunction((n) => document.querySelector('main').innerText.includes(n), { timeout }, needle);
  const fill = async (selector, value) => {
    await page.click(selector, { clickCount: 3 });
    await page.type(selector, value);
  };
  const submitAndNavigate = async (selector) => Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click(selector)]);

  // ---------- Shop ----------
  section('Shop');
  await go('/');
  check('the shop lists 12 products', (await text()).includes('12 products'));
  await fill('input[name=q]', 'colombia');
  await page.click('form.filters button[type=submit]');
  await waitText('3 products');
  check('search works and goes into the URL', page.url().includes('q=colombia'));
  await page.select('select[name=category]', 'tea');
  await waitText('Nothing found');
  check('search + category: no tea called colombia', (await text()).includes('Nothing found'));
  await go('/?category=equipment&sort=price_asc');
  const firstCard = await page.$eval('.card h3', (e) => e.textContent);
  check('a filtered URL opens filtered: cheapest equipment first', firstCard === 'Ceramic Pour-Over Dripper', firstCard);
  await page.click('.card');
  await page.waitForSelector('.price');
  check('a card opens its product page', page.url().includes('/product?slug=ceramic-pour-over-dripper'));

  // ---------- Login ----------
  section('Login and register');
  await go('/account');
  check('the account page sends a guest to log in', page.url().includes('/login?next=%2Faccount'));
  await fill('input[name=email]', DEMO.email);
  await fill('input[name=password]', 'wrong password');
  await page.click('form button[type=submit]');
  await page.waitForSelector('.alert.error');
  check('a wrong password shows the error', (await text()).includes('Wrong email, password or code'));
  await fill('input[name=password]', DEMO.password);
  await submitAndNavigate('form button[type=submit]');
  check('logging in goes back to the account', page.url().endsWith('/account'));
  await waitText('Hello, Demo Customer');
  check('the header shows the name and a log out button', (await header()).includes('Demo Customer') && (await header()).includes('Log out'));

  // ---------- Address ----------
  section('Address');
  await page.type('form.grid-form input[name=label]', 'Home');
  // the recipient's name comes from the profile already
  check('the recipient name starts from the profile', (await page.$eval('form.grid-form input[name=name]', (e) => e.value)) === 'Demo Customer');
  await page.type('form.grid-form input[name=phone]', '+380 67 123 45 67');
  await page.type('form.grid-form input[name=line1]', '1 Khreshchatyk St');
  await page.type('form.grid-form input[name=city]', 'Kyiv');
  await page.type('form.grid-form input[name=postalCode]', '01001');
  await page.type('form.grid-form input[name=country]', 'ua');
  await page.click('form.grid-form button[type=submit]');
  await waitText('01001 Kyiv, UA');
  check('a saved address shows up, country as UA', true);

  // ---------- Cart and order ----------
  section('Cart and order');
  await go('/product?slug=ethiopia-yirgacheffe');
  await fill('input[name=quantity]', '2');
  await page.click('form.buy button[type=submit]');
  await waitText('Added to your cart');
  check('the header cart count is 2', (await header()).includes('Cart (2)'));
  await go('/product?slug=hand-burr-grinder');
  await page.click('form.buy button[type=submit]');
  await go('/cart');
  await page.waitForSelector('select[name=shippingMethodId] option');
  let cartText = await text();
  check('the cart shows both lines and the items total $88.00', cartText.includes('Ethiopia Yirgacheffe') && cartText.includes('Hand Burr Grinder') && cartText.includes('$88.00'));
  check('delivery is free over $50 (Standard)', cartText.includes('Delivery: free') && cartText.includes('Total: $88.00'));
  await page.$eval('.qty', (input) => {
    input.value = '0';
    input.dispatchEvent(new Event('change'));
  });
  // Wait for the cart to be drawn again without that line ($59.00 was on the page already, so it is no signal).
  await page.waitForFunction(() => !document.querySelector('main').innerText.includes('Ethiopia Yirgacheffe'), { timeout: 8000 }).catch(() => {});
  cartText = await text();
  check('setting a quantity to 0 removes the line', !cartText.includes('Ethiopia Yirgacheffe'));
  await go('/product?slug=earl-grey');
  await page.click('form.buy button[type=submit]');
  await go('/cart');
  await page.waitForSelector('select[name=shippingMethodId] option');
  await page.type('textarea[name=note]', 'Leave it at the door');
  await submitAndNavigate('form.panel button[type=submit]');
  check('placing the order opens it', page.url().includes('/order?id=') && page.url().includes('placed=1'));
  await waitText('CB-1001');
  const orderText = await text();
  check('the order: CB-1001, waiting for payment, total $68.00, note', orderText.includes('Waiting for payment') && orderText.includes('$68.00') && orderText.includes('Leave it at the door'));
  check('the cart is empty afterwards', (await header()).includes('Cart (0)'));
  check('the customer sees only "Cancel"', (await text()).includes('Cancel the order') && !(await text()).includes('Mark as paid'));
  const orderUrl = page.url().replace('&placed=1', '');

  // a second order, to cancel
  await go('/product?slug=earl-grey');
  await page.click('form.buy button[type=submit]');
  await go('/cart');
  await page.waitForSelector('select[name=shippingMethodId] option');
  await submitAndNavigate('form.panel button[type=submit]');
  await waitText('CB-1002');
  await page.click('.button-row button.danger');
  await waitText('Cancelled');
  check('the customer cancels an unpaid order', (await text()).includes('Cancelled') && !(await text()).includes('Cancel the order'));

  await go('/account');
  await waitText('CB-1002');
  check('the account lists both orders', (await text()).includes('CB-1001') && (await text()).includes('CB-1002'));

  // ---------- Messages: the customer writes ----------
  section('Messages');
  await go('/messages');
  await page.waitForSelector('textarea[name=text]');
  check('a customer has Messages in the header and an empty conversation', (await header()).includes('Messages') && (await text()).includes('No messages yet'));
  await page.type('textarea[name=text]', 'Do you have decaf?');
  await page.click('form button[type=submit]');
  await waitText('Sent.');
  check('the message shows in the conversation, signed "You"', (await page.$eval('.thread', (e) => e.innerText)).includes('You') && (await text()).includes('Do you have decaf?'));

  // ---------- Staff ----------
  section('Staff');
  await page.click('#site-header button.link'); // Log out
  await page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => {});
  check('logging out shows "Log in" again', (await header()).includes('Log in'));
  await go('/login?next=' + encodeURIComponent(orderUrl.replace(BASE, '')));
  await fill('input[name=email]', ADMIN.email);
  await fill('input[name=password]', ADMIN.password);
  await submitAndNavigate('form button[type=submit]');
  await waitText('CB-1001');
  check('after login the admin lands on the order from ?next', page.url() === orderUrl);
  check('the admin sees "Mark as paid" and "Cancel"', (await text()).includes('Mark as paid') && (await text()).includes('Cancel the order'));
  await page.type('input[name=note]', 'Bank transfer');
  await page.click('.button-row button:not(.danger)');
  await waitText('Mark as shipped');
  await page.click('.button-row button');
  await waitText('Mark as completed');
  await page.click('.button-row button');
  await waitText('Completed');
  const history = await page.$eval('.history', (e) => e.innerText);
  check('paid -> shipped -> completed, with the note in the history', history.includes('Paid') && history.includes('Bank transfer') && history.includes('Completed') && !(await text()).includes('Mark as'));
  // Marking paid by hand recorded a payment; the admin gives part of it back.
  check('the order lists its payment, recorded by hand', (await text()).includes('Payments and refunds') && (await text()).includes('recorded by hand'));
  await fill('.refund-form input[name=amount]', '5');
  await page.type('.refund-form input[name=reason]', 'One bag arrived torn');
  await page.click('.refund-form button[type=submit]'); // the "Refund ...?" question is accepted above
  await waitText('Refunded $5.00');
  const afterRefund = await text();
  check('a $5 refund: in the history and the payments, the order stays completed', afterRefund.includes('Refunded $5.00: One bag arrived torn') && afterRefund.includes('−$5.00') && afterRefund.includes('left)') && (await page.$eval('h1 .badge', (e) => e.innerText)) === 'Completed');
  const refundEntry = await page.$eval('.history li:last-child', (e) => e.innerText);
  check('the refund entry in the history shows no status (it did not change), the totals show the refunded sum', refundEntry.startsWith('Refunded $5.00') && (await text()).includes('Refunded	−$5.00'));
  // ---------- Staff pages ----------
  section('Staff pages');
  check('the header only has the way into the staff pages (Inbox); the rest is in their menu', (await header()).includes('Inbox') && !(await header()).includes('Customers'));

  // The inbox: the customer's message waits; the admin answers it.
  await page.waitForFunction(() => document.querySelector('#site-header .count')?.textContent === '1', { timeout: 8000 }).catch(() => {});
  check('the header shows one conversation waiting in the Inbox', (await header()).includes('Inbox') && (await page.$eval('#site-header', (e) => e.querySelector('.count')?.textContent)) === '1');
  await go('/staff/inbox');
  await waitText('Do you have decaf?');
  const menu = await page.$eval('.sidebar', (e) => e.innerText);
  check('staff pages have the menu on the left, with the admin part, and the page marked', ['Inbox', 'Orders', 'Customers', 'Reports', 'Products', 'Shipping', 'Staff', 'Emails', 'Settings'].every((link) => menu.includes(link)) && (await page.$eval('.sidebar a.current', (e) => e.getAttribute('href'))) === '/staff/inbox');
  check('the inbox lists it as waiting, with the last message', (await text()).includes('Demo Customer') && (await text()).includes('Waiting for us') && (await text()).includes('1 new'));
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('table.inbox a')]);
  await page.waitForSelector('textarea[name=text]');
  await page.type('textarea[name=text]', 'Yes: Colombia decaf, in the shop now');
  await page.click('form button[type=submit]');
  await waitText('Colombia decaf, in the shop now');
  await page.waitForNetworkIdle({ idleTime: 300 });
  const conversationText = await text();
  check('the answer is in the conversation, signed by the admin, emailed, and the admin looks after it', conversationText.includes('(you)') && conversationText.includes('emailed') && conversationText.includes('Answered') && conversationText.includes('Looked after by'));
  // A Telegram chat nobody linked writes to the bot (posted to the webhook as Telegram would).
  const tgUpdate = { update_id: 1, message: { message_id: 1, date: 0, text: 'Hi, do you ship to Lviv?', chat: { id: 4242, type: 'private' }, from: { id: 4242, first_name: 'Stranger', username: 'stranger_tg' } } };
  const tgPosted = await fetch(`${BASE}/api/v1/telegram/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_WEBHOOK_SECRET }, body: JSON.stringify(tgUpdate) });
  check('a message written in Telegram reaches the shop', (await tgPosted.json()).outcome === 'message');
  await go('/staff/inbox?channel=telegram');
  await waitText('Stranger');
  check('the inbox shows the Telegram chat as not linked', (await text()).includes('Telegram') && (await text()).includes('not linked') && !(await text()).includes('Demo Customer'));
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('table.inbox a')]);
  await page.waitForSelector('textarea[name=text]');
  check('the conversation warns not to share order details, and offers no orders to pick', (await text()).includes('Do not share order details') && !(await page.$('select[name=order]')));
  await page.type('textarea[name=text]', 'Yes, in 1-2 days');
  await page.click('form button[type=submit]');
  await waitText('Yes, in 1-2 days');
  await page.waitForNetworkIdle({ idleTime: 300 });
  // The check server has no bot token, so Telegram cannot carry it: the page says so.
  check('the answer is not emailed; it goes to Telegram (failed here: no bot token)', (await text()).includes('Telegram failed') && !(await text()).includes('emailed'));

  await go('/account');
  await waitText('Work pages');
  check('the account points staff to their work pages', (await text()).includes('Work pages'));

  await go('/staff/orders');
  await waitText('2 orders');
  check('Orders lists every order', (await text()).includes('CB-1001') && (await text()).includes('CB-1002'));
  await page.select('select[name=status]', 'cancelled');
  await waitText('1 order');
  check('the status filter keeps the cancelled one and goes into the URL', (await text()).includes('CB-1002') && !(await text()).includes('CB-1001') && page.url().includes('status=cancelled'));
  await go('/staff/orders?number=cb-1001');
  await waitText('1 order');
  check('search by number (any letter case)', (await text()).includes('CB-1001'));
  check('the list shows a partial refund under the total', (await text()).includes('$5.00 refunded'));

  await go('/staff/customers?sort=spent');
  await waitText('customer');
  const customersText = await text();
  check('Customers shows the demo customer with $63.00 spent ($68.00 less the $5 refund)', customersText.includes('Demo Customer') && customersText.includes('$63.00'));
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('table a')]);
  await waitText('Recent orders');
  const card = await text();
  check("a customer's card: stats, contact, addresses, recent orders", card.includes('Spent') && card.includes('demo@copperbean.test') && card.includes('Kyiv') && card.includes('CB-1001'));
  check('the card shows the money detail, what they bought and the timeline', ['Paid', 'Average order', 'Refunded', 'What they bought', 'Timeline', 'Notes'].every((part) => card.includes(part)));

  // Staff notes: write one, pin it, edit it, delete it; each step redraws the card.
  await page.type('.notes textarea[name=text]', 'Likes light roasts');
  await page.click('.notes button[type=submit]');
  await waitText('Likes light roasts');
  check('a note is added and shows in the timeline too', (await text()).match(/Likes light roasts/g)?.length === 2);
  await page.click('::-p-xpath(//div[contains(@class,"note")]//button[text()="Pin"])');
  await page.waitForSelector('.note.pinned');
  check('the note is pinned', true);
  await page.click('::-p-xpath(//div[contains(@class,"note")]//button[text()="Edit"])');
  await page.waitForSelector('.note textarea');
  await page.$eval('.note textarea', (e) => (e.value = 'Likes light roasts, no decaf'));
  await page.click('.note button[type=submit]');
  await waitText('no decaf');
  check('the note is edited and marked so', (await text()).includes('· edited'));
  await page.click('::-p-xpath(//div[contains(@class,"note")]//button[text()="Delete"])');
  await waitText('No notes yet.');
  check('the note is deleted', !(await text()).includes('no decaf'));

  await go('/staff/reports');
  await waitText('Best sellers');
  const reportText = await text();
  check('Reports: money in and out today ($68.00 paid, $5.00 refunded, $63.00 net) and best sellers', reportText.includes('$68.00') && reportText.includes('$5.00') && reportText.includes('$63.00') && reportText.includes('Best sellers'));
  check('the chart has a bar for every day of the period', (await page.$$('.bar-slot')).length === 30);

  // ---------- Catalog: products and shipping ----------
  await go('/staff/products');
  await waitText('13 products');
  check('Products lists the whole catalog, the hidden one marked', (await text()).includes('Kenya AA') && (await text()).includes('hidden') && (await text()).includes('sold out'));
  await page.click('.page-head button'); // + New product
  await page.waitForSelector('form.grid-form input[name=name]');
  await page.type('form.grid-form input[name=name]', 'UI Check Roast');
  await page.type('form.grid-form input[name=price]', '9.50');
  await fill('form.grid-form input[name=stock]', '4');
  await page.click('form.grid-form button[type=submit]');
  await waitText('UI Check Roast is added (/ui-check-roast)');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('a new product is added with a slug made from its name', (await text()).includes('14 products') && (await text()).includes('$9.50'));
  await page.click('::-p-xpath(//tr[td/a[text()="UI Check Roast"]]//button[text()="Edit"])');
  await page.waitForSelector('form.grid-form input[name=price]');
  await fill('form.grid-form input[name=price]', '11');
  await page.click('form.grid-form button[type=submit]');
  await waitText('UI Check Roast is saved.');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('editing changes the price', (await text()).includes('$11.00') && !(await text()).includes('$9.50'));
  await page.click('::-p-xpath(//tr[td/a[text()="UI Check Roast"]]//button[text()="Hide"])');
  await waitText('UI Check Roast is hidden from the shop');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('hiding a product marks it and offers to show it again', !!(await page.$('::-p-xpath(//tr[td/a[text()="UI Check Roast"]]//button[text()="Show again"])')));

  await go('/staff/shipping');
  await waitText('International');
  check('Shipping lists the methods with prices, free thresholds and countries', (await text()).includes('Standard') && (await text()).includes('$50.00') && (await text()).includes('US, DE, PL, GB'));
  await page.click('.page-head button'); // + New method
  await page.waitForSelector('form.grid-form input[name=name]');
  await page.type('form.grid-form input[name=name]', 'Pickup point');
  await page.type('form.grid-form input[name=price]', '1.99');
  await page.type('form.grid-form input[name=countries]', 'ua, pl');
  await page.click('form.grid-form button[type=submit]');
  await waitText('Pickup point is saved');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('a new method is added, the countries in capitals', (await text()).includes('UA, PL') && (await text()).includes('$1.99'));
  await page.click('::-p-xpath(//tr[td[contains(., "Pickup point")]]//button[text()="Switch off"])');
  await waitText('Pickup point is not offered any more');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('switching it off keeps it in the list, marked off', !!(await page.$('::-p-xpath(//tr[td[contains(., "Pickup point")]]//button[text()="Switch on"])')));

  // ---------- Settings (admin) ----------
  await go('/staff/settings');
  await waitText('Login codes');
  const settingsText = await text();
  check('Settings lists the sections, each explained', ['Login codes', 'Orders', 'Website links', 'Texts and messages'].every((part) => settingsText.includes(part)));
  await page.click('details[data-section=addresses] summary');
  await fill('#setting-addresses-maxPerUser', '3');
  await page.click('details[data-section=addresses] button[type=submit]');
  await waitText('Addresses saved.');
  const addressesPanel = await page.$eval('details[data-section=addresses]', (e) => e.innerText);
  check('a saved setting is marked changed, with its default', addressesPanel.includes('1 changed') && addressesPanel.includes('Default: 10'));
  await page.click('details[data-section=messages] summary');
  await fill('#setting-messages-notEnoughStock', 'Only {left} of {nmae} left');
  await page.click('details[data-section=messages] button[type=submit]');
  await page.waitForSelector('details[data-section=messages] .alert.error');
  check('a text with an unknown placeholder is refused, naming it', (await page.$eval('details[data-section=messages] .alert.error', (e) => e.innerText)).includes('{nmae}'));
  await page.click('::-p-xpath(//details[@data-section="addresses"]//button[text()="Use the default"])');
  await waitText('Max per user is back to the default.');
  check('"Use the default" puts it back', !(await page.$eval('details[data-section=addresses]', (e) => e.innerText)).includes('changed'));

  await go('/staff/emails');
  await waitText('order.paid');
  const templateList = await page.$eval('.template-list', (e) => e.innerText);
  check('Emails lists the shop templates', ['otp.code', 'order.created', 'order.paid', 'order.shipped', 'order.cancelled'].every((key) => templateList.includes(key)));
  await page.evaluate(() => [...document.querySelectorAll('.template-link')].find((a) => a.textContent.includes('order.paid')).click());
  await page.waitForSelector('textarea[name=text]');
  check('the preview shows example values', (await page.$eval('.preview', (e) => e.innerText)).includes('CB-1042'));
  await page.$eval('input[name=subject]', (e) => {
    e.value = 'Paid: {number} ({totl})';
    e.dispatchEvent(new Event('input'));
  });
  await page.click('form.panel button[type=submit]');
  await page.waitForSelector('.alert.error');
  check('a typo in a placeholder is refused with the allowed list', (await text()).includes('{totl}') && (await text()).includes('{total}'));
  await page.$eval('input[name=subject]', (e) => {
    e.value = 'Thanks! Order {number} is paid';
    e.dispatchEvent(new Event('input'));
  });
  await page.click('form.panel button[type=submit]');
  await waitText('Saved.');
  check('a fixed subject saves', true);

  await page.click('.template-list button.link'); // + New template
  await page.type('input[name=key]', 'newsletter.welcome');
  await page.type('input[name=subject]', 'Welcome, {name}');
  await page.type('textarea[name=text]', 'Hello {name}!');
  await page.click('form.panel button[type=submit]');
  await waitText('nothing in the shop sends it yet');
  check('a custom template is created and opened', page.url().includes('key=newsletter.welcome'));
  await page.click('.button-row button.danger');
  await waitText('Deleted.');
  check('a custom template can be deleted', !(await page.$eval('.template-list', (e) => e.innerText)).includes('newsletter.welcome'));

  await go('/staff/team');
  await waitText('Add a member of staff');
  check('Staff lists the admin, marked as you, with no delete button for yourself', (await text()).includes('(you)') && (await page.$$('tbody button.danger')).length === 0);
  await page.type('form.grid-form input[name=name]', 'Olena Manager');
  await page.type('form.grid-form input[name=email]', 'olena@copperbean.test');
  await page.type('form.grid-form input[name=password]', 'olena password 1');
  await page.click('form.grid-form button[type=submit]');
  await waitText('Olena Manager can log in now as a manager');
  // The message comes first and the list is reloaded right after it: wait until the page's
  // requests are done, so the rows used below are the new ones, not ones about to be replaced.
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('the admin adds a manager', (await page.$eval('tbody', (e) => e.innerText)).includes('olena@copperbean.test'));
  // Rows are found by email: the order of the list changes with roles and dates.
  const olenaRow = "//tbody/tr[contains(., 'olena@copperbean.test')]";
  await (await page.$('::-p-xpath(' + olenaRow + '//select)')).select('admin');
  await waitText('Olena Manager is now an admin');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('a role is changed from the list', true);
  await (await page.$('::-p-xpath(' + olenaRow + '//button)')).click();
  await waitText('Olena Manager was deleted');
  await page.waitForNetworkIdle({ idleTime: 300 });
  check('a member of staff is removed', !(await page.$eval('tbody', (e) => e.innerText)).includes('olena@copperbean.test'));

  // ---------- Email code and register ----------
  section('Email code and registration');
  await page.click('#site-header button.link');
  await page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => {});
  await go('/login');
  await page.click('button[data-tab=code]');
  check('the code field shows only after a code is asked for', await page.$eval('input[name=code]', (i) => i.offsetParent === null));
  await fill('input[name=email]', 'nobody-tg@copperbean.test');
  await page.click('form button[value=telegram]');
  await waitText('linked to Telegram');
  check('"Send to Telegram" asks for the code from Telegram', (await text()).includes('Code from Telegram'));
  // A mistyped email: back to the first step without reloading the page.
  await page.click('::-p-xpath(//button[text()="Use another email"])');
  const editable = { readOnly: await page.$eval('input[name=email]', (i) => i.readOnly), ask: await page.$eval('form button[value=email]', (b) => b.offsetParent !== null), codeShown: (await text()).includes('Code from Telegram') };
  check('"Use another email" makes the email editable again', !editable.readOnly && editable.ask && !editable.codeShown, JSON.stringify(editable));
  await fill('input[name=email]', DEMO.email);
  await page.click('form button[type=submit]');
  await waitText('If this email is registered');
  const code = codeFor(DEMO.email);
  check('a code was "emailed" (printed by the dev mailer)', !!code);
  await page.type('input[name=code]', code);
  await submitAndNavigate('form .stack button[type=submit]');
  await waitText('Hello, Demo Customer');
  check('logging in with the code works', true);
  await page.waitForFunction(() => document.querySelector('#site-header .count')?.textContent === '1', { timeout: 8000 }).catch(() => {});
  check('the customer sees one unread message in the header', (await page.$eval('#site-header', (e) => e.querySelector('.count')?.textContent)) === '1');
  await go('/messages');
  await waitText('Colombia decaf');
  await page.waitForFunction(() => !document.querySelector('#site-header .count'), { timeout: 8000 }).catch(() => {});
  check('the answer is there, from the shop; opening it clears the count', (await text()).includes('from Copper Bean Coffee') && !(await page.$('#site-header .count')));
  check('a customer has no staff links', !(await header()).includes('Customers'));
  await go('/staff/orders');
  await waitText('Not for you');
  check('a customer opening a staff page is told it is not for them', true);

  await page.click('#site-header button.link');
  await page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => {});
  await go('/login');
  await page.click('button[data-tab=register]');
  await page.type('input[name=name]', 'New Visitor');
  await page.type('input[name=email]', 'visitor@example.com');
  await page.type('input[name=password]', 'visitor password');
  await submitAndNavigate('form button[type=submit]');
  await waitText('Hello, New Visitor');
  check('registering logs the new customer straight in', (await text()).includes('No orders yet'));

  // ---------- Token refresh ----------
  section('Session');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('cb.session'));
    s.accessToken = 'expired-or-broken';
    localStorage.setItem('cb.session', JSON.stringify(s));
  });
  await go('/account');
  await waitText('Hello, New Visitor');
  check('a dead access token is renewed with the refresh token, unnoticed', true);
  await page.evaluate(() => localStorage.setItem('cb.session', JSON.stringify({ accessToken: 'x', refreshToken: 'y'.repeat(43), user: { name: 'Ghost' } })));
  await go('/account');
  await page.waitForFunction(() => location.pathname === '/login', { timeout: 8000 }).catch(() => {});
  check('a session that cannot be renewed sends the user to log in', page.url().includes('/login'));

  // ---------- XSS ----------
  section('Safety');
  await page.evaluate(() => localStorage.removeItem('cb.session'));
  await go('/login?next=//evil.example');
  await page.click('button[data-tab=register]');
  await page.type('input[name=name]', '<img src=x onerror=alert(1)>');
  await page.type('input[name=email]', 'xss@example.com');
  await page.type('input[name=password]', 'xss password 1');
  await submitAndNavigate('form button[type=submit]');
  check('?next=//evil.example is ignored: stays on this site', page.url().startsWith(BASE + '/account'));
  await waitText('Hello, <img');
  check('a name with HTML in it is shown as text, not run', (await page.$('main img')) === null);

  // ---------- Saved cards, guest checkout ----------
  section('Saved cards and guest checkout');
  check('the account has a Saved cards section, empty until a card is saved on Stripe', (await text()).includes('Saved cards') && (await text()).includes('No saved cards'));
  await page.waitForSelector('::-p-xpath(//section[@id="telegram"]//button[text()="Connect Telegram"])');
  check('the account has a Telegram section, not linked yet', (await page.$eval('#telegram', (e) => e.innerText)).includes('@UiCheckBot'));
  await page.click('::-p-xpath(//section[@id="telegram"]//button[text()="Connect Telegram"])');
  await page.waitForSelector('#telegram a.button');
  check('Connect gives a one-time link that opens the bot', /^https:\/\/t\.me\/UiCheckBot\?start=[\w-]{32}$/.test(await page.$eval('#telegram a.button', (a) => a.href)));
  // Start pressed in Telegram (posted to the webhook as Telegram would): the page sees it linked.
  const startToken = new URL(await page.$eval('#telegram a.button', (a) => a.href)).searchParams.get('start');
  const linkUpdate = { update_id: 900001, message: { message_id: 1, date: 0, text: `/start ${startToken}`, chat: { id: 778001, type: 'private' }, from: { id: 778001, first_name: 'Demo', username: 'demo_tg' } } };
  await fetch(`${BASE}/api/v1/telegram/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_WEBHOOK_SECRET }, body: JSON.stringify(linkUpdate) });
  await page.waitForSelector('#telegram input[name=telegram-notifications]', { timeout: 10_000 });
  check('after Start in Telegram the page shows the chat linked, news on', (await page.$eval('#telegram', (e) => e.innerText)).includes('@demo_tg') && (await page.$eval('#telegram input[name=telegram-notifications]', (i) => i.checked)));
  await page.click('#telegram input[name=telegram-notifications]');
  await page.waitForNetworkIdle({ idleTime: 300 });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('#telegram input[name=telegram-notifications]');
  check('news in Telegram can be switched off, and it stays off', !(await page.$eval('#telegram input[name=telegram-notifications]', (i) => i.checked)));
  await page.click('::-p-xpath(//section[@id="telegram"]//button[text()="Unlink Telegram"])');
  await page.waitForSelector('::-p-xpath(//section[@id="telegram"]//button[text()="Connect Telegram"])');
  check('Unlink on the account page', true);
  await page.evaluate(() => localStorage.removeItem('cb.session'));
  await go('/product?slug=earl-grey');
  await page.click('form.buy button[type=submit]');
  await go('/cart');
  await page.waitForSelector('input[name=email]');
  check('a guest gets the order form with email and address, not "log in first"', (await text()).includes('Order as a guest'));
  await page.type('input[name=email]', 'gina@guest.test');
  await page.type('input[name=name]', 'Gina Guest');
  await page.type('input[name=phone]', '+380 67 765 43 21');
  await page.type('input[name=line1]', '5 Sadova St');
  await page.type('input[name=city]', 'Lviv');
  await page.type('input[name=postalCode]', '79000');
  await page.waitForSelector('select[name=shippingMethodId] option[value]:not([value=""])');
  await submitAndNavigate('form.panel button[type=submit]');
  await waitText('is placed');
  check('the order opens by its guest link (token after #), with Pay by card', page.url().includes('#token=') && (await text()).includes('Pay by card') && (await text()).includes('opens by its own link'));
  await page.reload({ waitUntil: 'networkidle0' });
  check('the link keeps working after a reload, with no login', (await text()).includes('Gina Guest') && !page.url().includes('/login'));
} catch (err) {
  failed++;
  console.log(`\n  ✘ the run stopped: ${err.message.split('\n')[0]}`);
  // Where it stopped: the lines of this script (or of the page's scripts) in the stack.
  console.log((err.stack ?? '').split('\n').filter((line) => line.includes('ui-check.js') || line.includes('/js/')).slice(0, 3).join('\n'));
  // What the page showed at that moment.
  const shown = await browser
    ?.pages()
    .then((pages) => pages.at(-1)?.$eval('main', (m) => m.innerText))
    .catch(() => null);
  if (shown) console.log(`  The page showed: ${shown.replace(/\s+/g, ' ').slice(0, 300)}`);
} finally {
  await browser?.close();
  server?.kill();
  try {
    await dropThrowaway(throwaway);
    console.log(`\nThe throwaway database "${DB}" was dropped.`);
  } catch (err) {
    console.log(`Could not drop ${DB}: ${err.message}`);
  }
  if (browserErrors.length) console.log('\nErrors in the browser:\n  ' + [...new Set(browserErrors)].join('\n  '));
  const serverErrors = serverLog.split('\n').filter((l) => /Unhandled error|Error:/.test(l));
  if (serverErrors.length) console.log('\nErrors in the server log:\n  ' + serverErrors.slice(0, 10).join('\n  '));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
