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

// One order: /order?id=...
page('Order', async (app) => {
  if (!requireLogin()) return;

  const draw = async () => {
    let order;
    try {
      order = await api('GET', `/orders/${encodeURIComponent(query('id') ?? '')}`);
    } catch (err) {
      if (err.status !== 404 && err.status !== 400) throw err;
      render(app, h('h1', {}, 'Order not found'), h('p', {}, h('a', { href: '/account' }, 'Back to my orders')));
      return;
    }
    document.title = `${order.number} · Copper Bean Coffee`;
    const a = order.shippingAddress;

    render(
      app,
      h('p', {}, session.isStaff ? h('a', { href: '/staff/orders' }, '← All orders') : h('a', { href: '/account' }, '← My orders')),
      query('placed') && notice(`Thank you! Order ${order.number} is placed. Unpaid orders are cancelled after an hour.`, 'success'),
      // Back from the Stripe page. "success" only means the customer finished there: the order turns
      // paid when Stripe's webhook reaches the server, a moment later.
      query('payment') === 'success' && order.status === 'pending_payment' && notice('Thank you! Stripe is confirming the payment; this page will show it as paid in a moment.', 'success'),
      query('payment') === 'cancelled' && order.status === 'pending_payment' && notice('The payment was not finished. You can try again.', 'warning'),
      query('payment') !== 'success' && payButton(order),
      h('h1', {}, `Order ${order.number} `, statusBadge(order.status)),
      h('p', { class: 'muted' }, `Placed ${date(order.createdAt)}`),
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
            order.statusHistory.map((step) => h('li', {}, h('strong', {}, STATUS_LABELS[step.status] ?? step.status), ` · ${date(step.at)}`, step.note ? ` · ${step.note}` : '', !step.by ? ' · by the shop' : '')),
          ),
        ),
      ),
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
      const now = await api('GET', `/orders/${encodeURIComponent(query('id'))}`).catch(() => null);
      if (now && now.status !== 'pending_payment') {
        history.replaceState(null, '', `/order?id=${now.id}`);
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
  if (order.status !== 'pending_payment' || String(order.customer) !== session.user?.id) return null;
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          // The website says where Stripe should send the customer back: this same page.
          const back = (result) => `${location.origin}/order?id=${order.id}&payment=${result}`;
          const payment = await api('POST', '/payments', { orderId: order.id, successUrl: back('success'), cancelUrl: back('cancelled') });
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
