import { api } from '../api.js';
import { page, requireRole } from '../layout.js';
import { h, money, render } from '../ui.js';

// /staff/reports?from=2026-11-01&to=2026-11-30: sales for a period, in the days of THIS browser.
// The server counts in UTC hours and knows no time zones; the page asks for the moments its own
// days start and end, and adds the hours it gets back up into its own days. So a payment at 00:30
// in Kyiv (22:30 UTC the day before) shows on the Kyiv day here, and on the UTC day in London.
// The period (local days) lives in the URL.
page('Reports', async (app) => {
  if (!requireRole(app)) return;

  const params = new URLSearchParams(location.search);
  const today = localDay(new Date());
  const from = h('input', { type: 'date', name: 'from', value: params.get('from') ?? shiftDay(today, -29) });
  const to = h('input', { type: 'date', name: 'to', value: params.get('to') ?? today });
  const results = h('div');

  const load = async () => {
    if (!from.value || !to.value) return;
    history.replaceState(null, '', `?${new URLSearchParams({ from: from.value, to: to.value })}`);
    render(results, h('p', { class: 'muted' }, 'Counting…'));
    // From the start of the first day to the start of the day after the last one, as moments.
    const query = new URLSearchParams({ from: dayStart(from.value).toISOString(), to: dayStart(shiftDay(to.value, 1)).toISOString() });
    const report = await api('GET', `/reports/sales?${query}`);
    const days = intoDays(report.hours, from.value, to.value > today ? today : to.value, today);
    render(results, summary(report.totals, days), chart(days), dayTable(days), productTable(report.products));
  };

  // Quick periods: the last n days up to today.
  const preset = (label, n) =>
    h(
      'button',
      {
        type: 'button',
        class: 'link',
        onclick: () => {
          to.value = today;
          from.value = shiftDay(today, -(n - 1));
          load();
        },
      },
      label,
    );

  const form = h(
    'form',
    {
      class: 'filters report-period',
      onsubmit: (event) => {
        event.preventDefault();
        load();
      },
    },
    h('label', {}, 'From', from),
    h('label', {}, 'To', to),
    h('button', { type: 'submit' }, 'Show'),
  );

  render(
    app,
    h('h1', {}, 'Sales'),
    h('p', { class: 'muted' }, 'Money counts on the day it moved: a payment on the day it came in, a refund on the day it was made.'),
    form,
    h('p', { class: 'button-row' }, 'Last: ', preset('7 days', 7), preset('30 days', 30), preset('90 days', 90), preset('year', 365)),
    results,
  );
  await load();
});

// A function, not a const arrow: page() runs the code above before this module has finished
// loading, and only function declarations exist that early.
function pad(n) {
  return String(n).padStart(2, '0');
}

// The browser's calendar day of a moment, as 'YYYY-MM-DD'.
function localDay(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The moment a local day starts (midnight here; the browser knows its summer time).
function dayStart(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// 'YYYY-MM-DD' plus n days, by the calendar.
function shiftDay(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + n));
}

// The UTC hours from the server added up into a row per local day, oldest first.
function intoDays(hours, from, to, today) {
  const days = [];
  const byDay = {};
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    byDay[day] = { day, live: day === today, paymentsCents: 0, payments: 0, refundsCents: 0, refunds: 0, netCents: 0, ordersPlaced: 0, newCustomers: 0 };
    days.push(byDay[day]);
  }
  for (const hour of hours) {
    const row = byDay[localDay(new Date(hour.at))];
    if (!row) continue;
    for (const key of ['paymentsCents', 'payments', 'refundsCents', 'refunds', 'netCents', 'ordersPlaced', 'newCustomers']) row[key] += hour[key];
  }
  return days;
}

const stat = (label, value, hint) => h('div', { class: 'panel stat' }, h('span', { class: 'muted small' }, label), h('strong', {}, value), hint && h('span', { class: 'muted small' }, hint));

function summary(totals, days) {
  const providers = Object.entries(totals.byProvider).map(([provider, cents]) => `${provider === 'manual' ? 'by hand' : provider} ${money(cents)}`).join(', ');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [
    h(
      'div',
      { class: 'stats' },
      stat('Payments in', money(totals.paymentsCents), `${totals.payments} payment${totals.payments === 1 ? '' : 's'}`),
      stat('Refunds out', totals.refundsCents ? `−${money(totals.refundsCents)}` : money(0), `${totals.refunds} refund${totals.refunds === 1 ? '' : 's'}`),
      stat('Net', money(totals.netCents)),
      stat('Average payment', totals.payments ? money(totals.averagePaymentCents) : '—'),
      stat('Orders placed', totals.ordersPlaced),
      stat('New customers', totals.newCustomers),
      stat('Days', days.length),
      stat('By', providers || '—'),
    ),
    h('p', { class: 'muted small' }, `Days in your time zone (${zone}). Today is counted live.`),
  ];
}

// Net money per day as bars (plain blocks with a height, no chart library). A day with more
// refunds than payments has a red bar.
function chart(days) {
  const peak = Math.max(1, ...days.map((d) => Math.abs(d.netCents)));
  return h(
    'div',
    { class: 'panel' },
    h('h3', {}, 'Net per day'),
    h(
      'div',
      { class: 'bars', role: 'img', 'aria-label': 'Net money per day' },
      days.map((d) =>
        h(
          'div',
          { class: 'bar-slot', title: `${d.day}: ${money(d.netCents)}` },
          h('div', { class: `bar${d.netCents < 0 ? ' negative' : ''}${d.live ? ' live' : ''}`, style: `height: ${Math.round((Math.abs(d.netCents) / peak) * 100)}%` }),
        ),
      ),
    ),
    h('div', { class: 'bar-axis muted small' }, h('span', {}, days[0]?.day ?? ''), h('span', {}, days.at(-1)?.day ?? '')),
  );
}

function dayTable(days) {
  const active = days.filter((d) => d.payments || d.refunds || d.ordersPlaced || d.newCustomers).reverse(); // newest first
  return [
    h('h2', {}, 'Per day'),
    active.length === 0
      ? h('p', { class: 'muted' }, 'Nothing happened in this period.')
      : h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Payments'), h('th', {}, 'Refunds'), h('th', {}, 'Net'), h('th', {}, 'Orders'), h('th', {}, 'New customers'))),
          h(
            'tbody',
            {},
            active.map((d) =>
              h(
                'tr',
                {},
                h('td', {}, d.day, d.live ? h('span', { class: 'muted small' }, ' (today)') : ''),
                h('td', {}, `${money(d.paymentsCents)} (${d.payments})`),
                h('td', {}, d.refunds ? `−${money(d.refundsCents)} (${d.refunds})` : '—'),
                h('td', {}, h('strong', {}, money(d.netCents))),
                h('td', {}, d.ordersPlaced),
                h('td', {}, d.newCustomers),
              ),
            ),
          ),
        ),
  ];
}

function productTable(products) {
  return [
    h('h2', {}, 'Best sellers'),
    products.length === 0
      ? h('p', { class: 'muted' }, 'No paid orders in this period.')
      : h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Sold'), h('th', {}, 'Sales'))),
          h('tbody', {}, products.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, p.quantity), h('td', {}, money(p.salesCents))))),
        ),
    h('p', { class: 'muted small' }, 'By the items of the orders paid in the period, at the prices they were bought for (refunds not taken off).'),
  ];
}
