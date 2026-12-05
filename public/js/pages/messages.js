import { api, session } from '../api.js';
import { page, requireLogin } from '../layout.js';
import { busy, h, notice, query, render } from '../ui.js';
import { thread } from '../thread.js';

// /messages: the customer's conversation with the shop. Everything the shop writes also comes by
// email, with a link here. ?order=<id> starts a message about that order (the order page links here).
page('Messages', async (app) => {
  if (!requireLogin()) return;
  if (session.isStaff) {
    render(app, h('h1', {}, 'Messages'), h('p', {}, 'Staff answer customers in the ', h('a', { href: '/staff/inbox' }, 'inbox'), '.'));
    return;
  }

  const draw = async ({ sent = false } = {}) => {
    const [{ items: conversations }, { items: messages }, { items: orders }] = await Promise.all([
      api('GET', '/conversations'),
      api('GET', '/messages?limit=50'),
      api('GET', '/orders?limit=20'),
    ]);
    // Opening the page reads what the shop wrote: the badge in the header goes away.
    const conversation = conversations[0];
    if (conversation?.unreadByCustomer > 0) {
      await api('PATCH', `/conversations/${conversation.id}`, { read: true });
      window.dispatchEvent(new Event('messages-changed'));
    }

    render(
      app,
      h('h1', {}, 'Messages'),
      h('p', { class: 'muted' }, 'Write to us about anything: an order, a coffee, delivery. We answer here and by email.'),
      h(
        'div',
        { class: 'panel' },
        thread(messages, {
          mine: (m) => m.author.type === 'customer',
          label: (m) => (m.author.type === 'customer' ? 'You' : m.author.type === 'staff' ? `${m.author.name} from Copper Bean Coffee` : m.author.name),
        }),
      ),
      sent && notice('Sent. We usually answer within a day.', 'success'),
      writeForm(orders, draw),
    );
    app.querySelector('.thread')?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  };

  await draw();
});

function writeForm(orders, redraw) {
  const text = h('textarea', { name: 'text', rows: 3, maxlength: 2000, required: true, placeholder: 'Your message' });
  const order = h(
    'select',
    { name: 'order' },
    h('option', { value: '' }, 'Not about an order'),
    orders.map((o) => h('option', { value: o.id }, `About order ${o.number}`)),
  );
  order.value = orders.some((o) => o.id === query('order')) ? query('order') : '';
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          await api('POST', '/messages', { text: text.value.trim(), ...(order.value ? { order: order.value } : {}) });
          history.replaceState(null, '', location.pathname);
          await redraw({ sent: true });
        });
      },
    },
    h('h3', {}, 'Write to us'),
    text,
    orders.length > 0 && order,
    h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Send')),
  );
  return form;
}
