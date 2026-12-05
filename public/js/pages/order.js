import { api, session } from '../api.js';
import { page, requireLogin } from '../layout.js';
import { busy, date, h, money, notice, query, render, statusBadge, STATUS_LABELS } from '../ui.js';

// What each role may do from each status. The server decides for real (the state machine in
// orders/model.js); this only chooses which buttons to show, so nobody sees a button that would fail.
const ACTIONS = {
  pending_payment: { paid: ['admin'], cancelled: ['customer', 'manager', 'admin'] },
  paid: { shipped: ['manager', 'admin'] },
  shipped: { completed: ['manager', 'admin'] },
};
const ACTION_LABELS = { paid: 'Mark as paid', cancelled: 'Cancel the order', shipped: 'Mark as shipped', completed: 'Mark as completed' };

// A guest order opens by its guest link: /order?id=...#token=... The token is after # so the
// browser never sends it anywhere by itself; this page puts it in a header for our own API.
const guestToken = new URLSearchParams(location.hash.slice(1)).get('token');
const asGuest = guestToken ? { headers: { 'x-order-token': guestToken } } : {};
const getOrder = (id) => api('GET', `/orders/${encodeURIComponent(id ?? '')}`, undefined, asGuest);

// One order: /order?id=... (logged in) or /order?id=...#token=... (a guest)
page('Order', async (app) => {
  if (!guestToken && !requireLogin()) return;

  const draw = async () => {
    let order;
    try {
      order = await getOrder(query('id'));
    } catch (err) {
      if (err.status !== 404 && err.status !== 400) throw err;
      render(app, h('h1', {}, 'Order not found'), h('p', {}, h('a', { href: '/account' }, 'Back to my orders')));
      return;
    }
    // The order's money: payments and refunds (a customer gets their own, as with the order).
    const { items: transactions } = session.get() ? await api('GET', `/transactions?order=${order.id}&limit=50`).catch(() => ({ items: [] })) : { items: [] };
    document.title = `${order.number} · Copper Bean Coffee`;
    const a = order.shippingAddress;

    render(
      app,
      h('p', {}, session.isStaff ? h('a', { href: '/staff/orders' }, '← All orders') : session.get() ? h('a', { href: '/account' }, '← My orders') : h('a', { href: '/' }, '← Shop')),
      query('placed') && notice(`Thank you! Order ${order.number} is placed. Unpaid orders are cancelled after an hour.`, 'success'),
      // A guest: this page is their only way back to the order, so say where the link is.
      !session.get() && guestToken && notice('This order opens by its own link, which we also sent to your email. To see all your orders in one place, log in with a code sent to that email: your account is already there.'),
      // Back from the Stripe page. "success" only means the customer finished there: the order turns
      // paid when Stripe's webhook reaches the server, a moment later.
      query('payment') === 'success' && order.status === 'pending_payment' && notice('Thank you! Stripe is confirming the payment; this page will show it as paid in a moment.', 'success'),
      query('payment') === 'cancelled' && order.status === 'pending_payment' && notice('The payment was not finished. You can try again.', 'warning'),
      query('payment') !== 'success' && payButton(order),
      h('h1', {}, `Order ${order.number} `, statusBadge(order.status)),
      h(
        'p',
        { class: 'muted' },
        `Placed ${date(order.createdAt)}`,
        // A question about the order goes into the customer's conversation with the shop.
        session.isStaff
          ? [' · ', h('a', { href: `/staff/conversation?customer=${order.customer}` }, 'Write to the customer')]
          : session.user?.id === String(order.customer) && [' · ', h('a', { href: `/messages?order=${order.id}` }, 'Ask us about this order')],
      ),
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Price'), h('th', {}, 'Qty'), h('th', {}, 'Sum'))),
        h(
          'tbody',
          {},
          order.items.map((item) =>
            h('tr', {}, h('td', {}, item.name), h('td', {}, money(item.unitPriceCents)), h('td', {}, item.quantity), h('td', {}, money(item.unitPriceCents * item.quantity))),
          ),
        ),
        h(
          'tfoot',
          {},
          h('tr', {}, h('td', { colspan: 3 }, 'Items'), h('td', {}, money(order.subtotalCents))),
          h('tr', {}, h('td', { colspan: 3 }, `Delivery: ${order.shipping.name}`), h('td', {}, order.shipping.priceCents ? money(order.shipping.priceCents) : 'free')),
          h('tr', { class: 'total' }, h('td', { colspan: 3 }, 'Total'), h('td', {}, money(order.totalCents))),
          order.refundedCents > 0 && h('tr', {}, h('td', { colspan: 3 }, 'Refunded'), h('td', {}, `−${money(order.refundedCents)}`)),
        ),
      ),
      h(
        'div',
        { class: 'two-columns' },
        h(
          'div',
          { class: 'panel' },
          h('h3', {}, 'Delivery address'),
          h('p', {}, a.name, h('br'), a.line1, a.line2 ? [h('br'), a.line2] : null, h('br'), `${a.postalCode} ${a.city}, ${a.country}`, h('br'), a.phone),
          order.note && [h('h3', {}, 'Note'), h('p', {}, order.note)],
        ),
        h(
          'div',
          { class: 'panel' },
          h('h3', {}, 'History'),
          h(
            'ol',
            { class: 'history' },
            // An entry with the same status as the one before changed nothing but the money (a part
            // refunded): it shows only its note, so it does not read as the status changing again.
            order.statusHistory.map((step, i) =>
              i > 0 && step.status === order.statusHistory[i - 1].status
                ? h('li', {}, step.note ?? '', ` · ${date(step.at)}`)
                : h('li', {}, h('strong', {}, STATUS_LABELS[step.status] ?? step.status), ` · ${date(step.at)}`, step.note ? ` · ${step.note}` : '', i > 0 && !step.by ? ' · by the shop' : ''),
            ),
          ),
        ),
      ),
      moneyPanel(transactions, draw),
      actions(order, draw),
    );
  };

  await draw();

  // Back from Stripe with a payment: the order turns paid when the webhook arrives, usually a few
  // seconds later; if the webhook is lost, the job reconcile-payments settles it within minutes.
  // Look again every 2 seconds for half a minute, then every 10 seconds, for up to 10 minutes;
  // a failed look (network) is just skipped. Redraw once the order has changed.
  if (query('payment') === 'success') {
    const started = Date.now();
    while (Date.now() - started < 10 * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, Date.now() - started < 30_000 ? 2000 : 10_000));
      const now = await getOrder(query('id')).catch(() => null);
      if (now && now.status !== 'pending_payment') {
        history.replaceState(null, '', `/order?id=${now.id}${location.hash}`);
        await draw();
        return;
      }
    }
    app.prepend(notice('The payment is taking longer to confirm than usual. Reload the page in a few minutes; if it still shows unpaid, contact us.', 'warning'));
  }
});

// "Pay by card" for the customer's own unpaid order: the server opens a Stripe payment page and the
// browser goes there. The card is typed on Stripe's page, never on ours.
function payButton(order) {
  const mine = guestToken || String(order.customer) === session.user?.id;
  if (order.status !== 'pending_payment' || !mine) return null;
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          // The website says where Stripe should send the customer back: this same page.
          const back = (result) => `${location.origin}/order?id=${order.id}&payment=${result}${location.hash}`;
          const payment = await api('POST', '/payments', { orderId: order.id, successUrl: back('success'), cancelUrl: back('cancelled') }, asGuest);
          location.href = payment.details.checkoutUrl;
        });
      },
    },
    h('h3', {}, `To pay: ${money(order.totalCents)}`),
    order.payBy && h('p', { class: 'muted' }, `Please pay before ${date(order.payBy)}, otherwise the order is cancelled.`),
    h('button', { type: 'submit' }, 'Pay by card'),
    h('p', { class: 'muted small' }, 'You go to a secure Stripe page and come back here. Test card: 4242 4242 4242 4242, any future date, any CVC.'),
  );
  return form;
}

// The buttons this user may press now.
function actions(order, redraw) {
  const role = session.user?.role;
  const allowed = Object.entries(ACTIONS[order.status] ?? {}).filter(([, roles]) => roles.includes(role));
  if (allowed.length === 0) return null;

  const note = h('input', { name: 'note', maxlength: 500, placeholder: 'A note for the history (optional)' });
  const form = h(
    'form',
    { class: 'panel stack', onsubmit: (event) => event.preventDefault() },
    h('h3', {}, 'Actions'),
    note,
    h(
      'div',
      { class: 'button-row' },
      allowed.map(([status]) =>
        h(
          'button',
          {
            type: 'button',
            class: status === 'cancelled' ? 'danger' : '',
            onclick: () => {
              if (status === 'cancelled' && !confirm('Cancel this order? The items go back on sale.')) return;
              busy(form, async () => {
                await api('PATCH', `/orders/${order.id}`, { status, ...(note.value.trim() ? { note: note.value.trim() } : {}) });
                await redraw();
              });
            },
          },
          ACTION_LABELS[status],
        ),
      ),
    ),
  );
  return form;
}

// ---------- Payments and refunds ----------

const TRANSACTION_LABELS = { pending: 'In progress', succeeded: 'Done', failed: 'Failed', expired: 'Expired' };

// What the order's money did. Payment pages that closed unpaid are left out: they are noise for
// people reading the order. An admin also gets a refund form under each payment with money left.
function moneyPanel(transactions, redraw) {
  const shown = transactions.filter((tx) => tx.status !== 'expired').reverse(); // oldest first, like the history
  if (shown.length === 0) return null;
  const isAdmin = session.user?.role === 'admin';
  const refundable = shown.filter((tx) => tx.type === 'payment' && tx.status === 'succeeded' && tx.amountCents > (tx.refundedCents ?? 0));
  return h(
    'div',
    { class: 'panel' },
    h('h3', {}, 'Payments and refunds'),
    h(
      'table',
      { class: 'table' },
      h(
        'tbody',
        {},
        shown.map((tx) =>
          h(
            'tr',
            {},
            h('td', {}, tx.type === 'refund' ? 'Refund' : 'Payment'),
            h('td', {}, `${tx.type === 'refund' ? '−' : ''}${money(tx.amountCents)}`),
            h('td', {}, TRANSACTION_LABELS[tx.status] ?? tx.status),
            h('td', {}, describe(tx)),
            h('td', { class: 'muted' }, date(tx.createdAt)),
          ),
        ),
      ),
    ),
    isAdmin && refundable.map((payment) => refundForm(payment, redraw)),
  );
}

// "visa •••• 4242", "recorded by hand", plus the note (a refund's reason).
function describe(tx) {
  const card = tx.details?.card;
  const how = card ? `${card.brand} •••• ${card.last4}` : tx.type === 'payment' && tx.provider === 'manual' ? 'recorded by hand' : '';
  // reason: the refund's, for everyone; note: staff only (the server leaves it out for customers).
  return [how, tx.reason, tx.note, tx.details?.failure && `failed: ${tx.details.failure}`].filter(Boolean).join(' · ');
}

// Admin: give money back from one payment, all of what is left or a part.
function refundForm(payment, redraw) {
  const left = payment.amountCents - (payment.refundedCents ?? 0);
  const amount = h('input', { type: 'number', name: 'amount', min: '0.01', max: (left / 100).toFixed(2), step: '0.01', value: (left / 100).toFixed(2), required: true });
  const reason = h('input', { name: 'reason', maxlength: 300, placeholder: 'Reason (the customer sees it in the email)' });
  const form = h(
    'form',
    {
      class: 'stack refund-form',
      onsubmit: (event) => {
        event.preventDefault();
        const cents = Math.round(Number(amount.value) * 100);
        const how = payment.details?.card ? 'to the card' : 'as given back by hand';
        if (!confirm(`Refund ${money(cents)} ${how}? This cannot be undone.`)) return;
        busy(form, async () => {
          await api('POST', '/refunds', { paymentId: payment.id, amountCents: cents, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) });
          await redraw();
        });
      },
    },
    h('h4', {}, `Refund from the payment of ${money(payment.amountCents)}`, left < payment.amountCents ? ` (${money(left)} left)` : ''),
    h('label', {}, 'Amount, $ ', amount),
    reason,
    h('button', { type: 'submit', class: 'danger' }, 'Refund'),
  );
  return form;
}
