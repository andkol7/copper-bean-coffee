import { api, session } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, date, h, money, orderTotal, query, render, statusBadge, STATUS_LABELS } from '../ui.js';

// /staff/customer?id=...: one customer's card for the CRM: money, staff notes, what they bought,
// recent orders, the timeline of everything that happened, contact and addresses.
page('Customer', async (app) => {
  if (!requireRole(app)) return;

  const draw = async () => {
    let c;
    try {
      c = await api('GET', `/customers/${encodeURIComponent(query('id') ?? '')}`);
    } catch (err) {
      if (err.status !== 404 && err.status !== 400) throw err;
      render(app, h('h1', {}, 'Customer not found'), h('p', {}, h('a', { href: '/staff/customers' }, '← All customers')));
      return;
    }
    const { items: notes } = await api('GET', `/notes?customer=${c.id}&limit=50`);
    document.title = `${c.name} · Copper Bean Coffee`;
    const s = c.stats;

    render(
      app,
      h('p', {}, h('a', { href: '/staff/customers' }, '← All customers')),
      h('h1', {}, c.name, c.guest && [' ', h('span', { class: 'badge' }, 'guest')]),
      !c.deletedAt && h('p', {}, h('a', { class: 'button', href: `/staff/conversation?customer=${c.id}` }, 'Messages')),
      c.guest && h('div', { class: 'alert info' }, 'Ordered without an account. Logging in with a code sent to this email turns it into an ordinary account with these orders.'),
      c.deletedAt && h('div', { class: 'alert warning' }, 'This account was deleted: the personal data is wiped, the orders are kept.'),
      h(
        'div',
        { class: 'stats' },
        stat('Orders', s.paidOrders === s.orders ? s.orders : `${s.orders} (${s.paidOrders} paid)`),
        // Read left to right: paid - refunded = spent (the money the shop kept).
        stat('Paid', money(s.paidCents)),
        stat('Refunded', s.refundedCents ? `−${money(s.refundedCents)}` : money(0)),
        stat('Spent', money(s.spentCents)),
        stat('Average order', s.paidOrders ? money(s.averageOrderCents) : '—'),
        stat('First order', s.firstOrderAt ? date(s.firstOrderAt) : '—'),
        stat('Last order', s.lastOrderAt ? date(s.lastOrderAt) : '—'),
        stat('Customer since', date(c.createdAt)),
      ),
      notesPanel(c, notes, draw),
      h(
        'div',
        { class: 'two-columns' },
        h('div', { class: 'panel' }, h('h3', {}, 'Contact'), h('p', {}, c.email, h('br'), c.phone ?? h('span', { class: 'muted' }, 'no phone')), h('p', { class: 'muted small' }, c.emailVerifiedAt ? `Email confirmed ${date(c.emailVerifiedAt)}` : 'Email not confirmed yet (no login with an email code)')),
        h(
          'div',
          { class: 'panel' },
          h('h3', {}, 'Addresses'),
          c.addresses.length
            ? c.addresses.map((a) => h('p', {}, a.label && h('strong', {}, a.label, h('br')), a.name, ', ', a.line1, ', ', `${a.postalCode} ${a.city}, ${a.country}`))
            : h('p', { class: 'muted' }, 'None saved.'),
        ),
      ),
      purchasesTable(c.purchases),
      recentOrders(c),
      timelineList(c.timeline),
    );
  };

  await draw();
});

const stat = (label, value) => h('div', { class: 'panel stat' }, h('span', { class: 'muted small' }, label), h('strong', {}, value));

// ---------- Staff notes ----------

// Notes are for staff only; the customer never sees them. Pinned ones stay on top.
// Any staff member may pin; editing and deleting is for the author or an admin (the server checks).
function notesPanel(customer, notes, redraw) {
  const text = h('textarea', { name: 'text', rows: 2, maxlength: 2000, required: true, placeholder: 'A note about this customer (only staff see it)' });
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          await api('POST', '/notes', { customer: customer.id, text: text.value.trim() });
          await redraw();
        });
      },
    },
    text,
    h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Add note')),
  );
  return h('div', { class: 'panel stack notes' }, h('h3', {}, 'Notes'), form, notes.length ? notes.map((note) => noteItem(note, redraw)) : h('p', { class: 'muted' }, 'No notes yet.'));
}

function noteItem(note, redraw) {
  const mayEdit = note.author === session.user?.id || session.user?.role === 'admin';
  const box = h('div', { class: `note${note.pinned ? ' pinned' : ''}` });
  const act = (action) => () => busy(box, async () => {
    await action();
    await redraw();
  });

  const show = () =>
    render(
      box,
      h('p', { class: 'note-text' }, note.text),
      h(
        'div',
        { class: 'button-row small' },
        h('span', { class: 'muted' }, note.pinned ? '📌 ' : '', `${note.authorName} · ${date(note.createdAt)}`, note.editedAt ? ' · edited' : ''),
        h('button', { type: 'button', class: 'link', onclick: act(() => api('PATCH', `/notes/${note.id}`, { pinned: !note.pinned })) }, note.pinned ? 'Unpin' : 'Pin'),
        mayEdit && h('button', { type: 'button', class: 'link', onclick: edit }, 'Edit'),
        mayEdit &&
          h(
            'button',
            { type: 'button', class: 'link danger', onclick: () => confirm('Delete this note?') && act(() => api('DELETE', `/notes/${note.id}`))() },
            'Delete',
          ),
      ),
    );

  function edit() {
    const text = h('textarea', { rows: 3, maxlength: 2000, required: true, value: note.text });
    const form = h(
      'form',
      {
        class: 'stack',
        onsubmit: (event) => {
          event.preventDefault();
          busy(form, async () => {
            await api('PATCH', `/notes/${note.id}`, { text: text.value.trim() });
            await redraw();
          });
        },
      },
      text,
      h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Save'), h('button', { type: 'button', class: 'link', onclick: show }, 'Cancel')),
    );
    render(box, form);
    text.focus();
  }

  show();
  return box;
}

// ---------- What they bought ----------

// Per product over paid orders (paid, shipped, completed), biggest spend first.
function purchasesTable(purchases) {
  return [
    h('h2', {}, 'What they bought'),
    purchases.length === 0
      ? h('p', { class: 'muted' }, 'Nothing paid for yet.')
      : h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Quantity'), h('th', {}, 'Orders'), h('th', {}, 'Spent'), h('th', {}, 'Last bought'))),
          h(
            'tbody',
            {},
            purchases.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, p.quantity), h('td', {}, p.orders), h('td', {}, money(p.spentCents)), h('td', {}, date(p.lastBoughtAt)))),
          ),
        ),
  ];
}

function recentOrders(c) {
  return [
    h('h2', {}, 'Recent orders'),
    c.recentOrders.length === 0
      ? h('p', { class: 'muted' }, 'No orders yet.')
      : [
          h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Order'), h('th', {}, 'Date'), h('th', {}, 'Status'), h('th', {}, 'Total'))),
            h(
              'tbody',
              {},
              c.recentOrders.map((order) =>
                h('tr', {}, h('td', {}, h('a', { href: `/order?id=${order.id}` }, order.number)), h('td', {}, date(order.createdAt)), h('td', {}, statusBadge(order.status)), h('td', {}, orderTotal(order))),
              ),
            ),
          ),
          c.stats.orders > c.recentOrders.length && h('p', {}, h('a', { href: `/staff/orders?customer=${c.id}` }, `All ${c.stats.orders} orders of this customer →`)),
        ],
  ];
}

// ---------- Timeline ----------

const BY = { shop: 'by the shop', customer: 'by the customer' };

// Everything that happened, newest first: order status steps, staff notes and messages.
function timelineList(events) {
  return [
    h('h2', {}, 'Timeline'),
    events.length === 0
      ? h('p', { class: 'muted' }, 'Nothing yet.')
      : h(
          'ol',
          { class: 'history timeline' },
          events.map((e) =>
            e.type === 'note'
              ? h('li', {}, h('strong', {}, 'Note'), ` · ${date(e.at)} · ${e.byName}: `, e.note)
              : e.type === 'message'
                ? h('li', {}, h('a', { href: `/staff/conversation?id=${e.conversation}` }, 'Message'), ` · ${date(e.at)} · ${e.byName}: `, e.text)
                : h(
                  'li',
                  {},
                  h('a', { href: `/order?id=${e.order}` }, e.number),
                  ' ',
                  h('strong', {}, STATUS_LABELS[e.status] ?? e.status),
                  ` · ${date(e.at)} · ${e.by === 'staff' ? `by ${e.byName ?? 'staff'}` : BY[e.by]}`,
                  e.note ? ` · ${e.note}` : '',
                ),
          ),
        ),
  ];
}
