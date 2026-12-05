import { api, session } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, h, query, render } from '../ui.js';
import { CONVERSATION_LABELS, conversationBadge, thread } from '../thread.js';

const DELIVERY_LABELS = { sent: 'emailed', skipped: 'email switched off', failed: 'email failed' };

// /staff/conversation?id=...: one customer's conversation. ?customer=<id> opens it from the customer
// card, also when there is none yet: staff may write first (the message creates it).
page('Conversation', async (app) => {
  if (!requireRole(app)) return;

  const draw = async () => {
    // The conversation, by its id or by the customer's.
    let conversation = null;
    if (query('id')) conversation = await api('GET', `/conversations/${encodeURIComponent(query('id'))}`).catch((err) => (err.status === 404 || err.status === 400 ? null : Promise.reject(err)));
    else if (query('customer')) conversation = (await api('GET', `/conversations?customer=${encodeURIComponent(query('customer'))}`).catch(() => ({ items: [] }))).items[0] ?? null;
    const customerId = conversation ? String(conversation.customer?.id ?? conversation.customer) : query('customer');
    const customer = customerId ? await api('GET', `/customers/${encodeURIComponent(customerId)}`).catch(() => null) : null;
    if (!customer) {
      render(app, h('h1', {}, 'Conversation not found'), h('p', {}, h('a', { href: '/staff/inbox' }, '← Inbox')));
      return;
    }

    const { items: messages } = conversation ? await api('GET', `/messages?conversation=${conversation.id}&limit=50`) : { items: [] };
    // Opening it reads what the customer wrote.
    if (conversation?.unreadByStaff > 0) {
      conversation = await api('PATCH', `/conversations/${conversation.id}`, { read: true });
      window.dispatchEvent(new Event('messages-changed'));
    }
    document.title = `${customer.name} · Conversation · Copper Bean Coffee`;

    render(
      app,
      h('p', {}, h('a', { href: '/staff/inbox' }, '← Inbox'), ' · ', h('a', { href: `/staff/customer?id=${customer.id}` }, 'Customer card')),
      h('h1', {}, customer.name, ' ', conversation ? conversationBadge(conversation.status) : null, customer.guest ? [' ', h('span', { class: 'badge' }, 'guest')] : null),
      h('p', { class: 'muted' }, customer.email, customer.guest ? ' · ordered without an account: answers reach them by email only' : ''),
      conversation && controls(conversation, draw),
      h(
        'div',
        { class: 'panel' },
        thread(messages, {
          mine: (m) => m.author.type !== 'customer',
          label: (m) => (m.author.type === 'staff' && m.author.user === session.user?.id ? `${m.author.name} (you)` : m.author.name),
          // Where the shop's message went besides the website.
          extra: (m) => m.deliveries?.length > 0 && h('div', { class: 'muted small' }, m.deliveries.map((d) => DELIVERY_LABELS[d.status] ?? d.status).join(', ')),
        }),
      ),
      writeForm(customer, draw),
    );
    app.querySelector('.thread')?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  };

  await draw();
});

// Status and who looks after it.
function controls(conversation, redraw) {
  const box = h('div', { class: 'button-row conversation-controls' });
  const change = (body) => () =>
    busy(box, async () => {
      await api('PATCH', `/conversations/${conversation.id}`, body);
      await redraw();
    });
  const mine = conversation.assignee === session.user?.id;
  render(
    box,
    h('span', { class: 'muted' }, 'Looked after by ', h('strong', {}, conversation.assigneeName ?? 'nobody')),
    !mine && h('button', { type: 'button', class: 'link', onclick: change({ assignee: session.user.id }) }, 'Take it'),
    conversation.assignee && h('button', { type: 'button', class: 'link', onclick: change({ assignee: null }) }, 'Let it go'),
    conversation.status !== 'closed'
      ? h('button', { type: 'button', class: 'link', onclick: change({ status: 'closed' }) }, 'Close')
      : h('button', { type: 'button', class: 'link', onclick: change({ status: 'open' }) }, `Reopen (${CONVERSATION_LABELS.open.toLowerCase()})`),
  );
  return box;
}

function writeForm(customer, redraw) {
  const text = h('textarea', { name: 'text', rows: 3, maxlength: 2000, required: true, placeholder: `A message to ${customer.name} (they get it by email too)` });
  const order = h(
    'select',
    { name: 'order' },
    h('option', { value: '' }, 'Not about an order'),
    customer.recentOrders.map((o) => h('option', { value: o.id }, `About order ${o.number}`)),
  );
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          const message = await api('POST', '/messages', { customer: customer.id, text: text.value.trim(), ...(order.value ? { order: order.value } : {}) });
          // Opened from the customer card without a conversation: now there is one.
          if (!query('id')) history.replaceState(null, '', `/staff/conversation?id=${message.conversation}`);
          await redraw();
        });
      },
    },
    h('h3', {}, 'Answer'),
    text,
    customer.recentOrders.length > 0 && order,
    h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Send')),
  );
  return form;
}
