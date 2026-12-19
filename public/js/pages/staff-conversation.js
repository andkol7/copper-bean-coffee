import { api, session } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, h, notice, query, render } from '../ui.js';
import { CONVERSATION_LABELS, channelBadges, conversationBadge, personOf, thread } from '../thread.js';

const DELIVERY_LABELS = {
  email: { sent: 'emailed', skipped: 'email switched off', failed: 'email failed' },
  telegram: { sent: 'sent to Telegram', skipped: 'not sent to Telegram', failed: 'Telegram failed' },
};

// /staff/conversation?id=...: one conversation, on the website or in Telegram. ?customer=<id> opens
// the customer's website conversation from the customer card, also when there is none yet: staff
// may write first there (the message creates it). In Telegram the person always writes first.
page('Conversation', async (app) => {
  if (!requireRole(app)) return;

  const draw = async () => {
    // The conversation, by its id or by the customer's.
    let conversation = null;
    if (query('id')) conversation = await api('GET', `/conversations/${encodeURIComponent(query('id'))}`).catch((err) => (err.status === 404 || err.status === 400 ? null : Promise.reject(err)));
    else if (query('customer')) conversation = (await api('GET', `/conversations?channel=site&customer=${encodeURIComponent(query('customer'))}`).catch(() => ({ items: [] }))).items[0] ?? null;
    const telegram = conversation?.channel === 'telegram';
    const customerId = conversation ? conversation.customer?.id : query('customer');
    const customer = customerId ? await api('GET', `/customers/${encodeURIComponent(customerId)}`).catch(() => null) : null;
    // A website conversation needs its customer; a Telegram chat nobody is linked to has none.
    if (!customer && !(telegram && !conversation.customer)) {
      render(app, h('h1', {}, 'Conversation not found'), h('p', {}, h('a', { href: '/staff/inbox' }, '← Inbox')));
      return;
    }

    const { items: messages } = conversation ? await api('GET', `/messages?conversation=${conversation.id}&limit=50`) : { items: [] };
    // Opening it reads what the customer wrote.
    if (conversation?.unreadByStaff > 0) {
      conversation = await api('PATCH', `/conversations/${conversation.id}`, { read: true });
      window.dispatchEvent(new Event('messages-changed'));
    }
    const name = customer?.name ?? personOf(conversation);
    document.title = `${name} · Conversation · Copper Bean Coffee`;
    const tg = conversation?.telegram ?? {};

    render(
      app,
      h('p', {}, h('a', { href: '/staff/inbox' }, '← Inbox'), customer && [' · ', h('a', { href: `/staff/customer?id=${customer.id}` }, 'Customer card')]),
      h('h1', {}, name, ' ', conversation ? conversationBadge(conversation.status) : null, customer?.guest ? [' ', h('span', { class: 'badge' }, 'guest')] : null, conversation && channelBadges(conversation)),
      telegram
        ? h('p', { class: 'muted' }, 'In Telegram', tg.username ? ` as @${tg.username}` : '', customer && tg.linked ? ` · linked to ${customer.email}` : '', ' · answers go to that chat only')
        : h('p', { class: 'muted' }, customer.email, customer.guest ? ' · ordered without an account: answers reach them by email only' : ''),
      telegram && !tg.linked && notice(`This Telegram chat is not linked to a shop account${customer ? ` now (it was linked to ${customer.email} before)` : ''}: we do not know who is writing. Do not share order details or personal data here. To talk about an order, ask them to send /link to the bot first.`, 'warning'),
      telegram && tg.blocked && notice('They blocked the bot: answers do not reach them until they start it again.', 'warning'),
      conversation && controls(conversation, draw),
      h(
        'div',
        { class: 'panel' },
        thread(messages, {
          mine: (m) => m.author.type !== 'customer',
          label: (m) => (m.author.type === 'staff' && m.author.user === session.user?.id ? `${m.author.name} (you)` : m.author.name),
          // Where the shop's message went besides the website.
          extra: (m) => m.deliveries?.length > 0 && h('div', { class: 'muted small' }, m.deliveries.map((d) => DELIVERY_LABELS[d.channel]?.[d.status] ?? d.status).join(', ')),
        }),
      ),
      writeForm({ conversation, customer, name }, draw),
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

// Answers go into this conversation; from the customer card without one, into a new website one.
function writeForm({ conversation, customer, name }, redraw) {
  const telegram = conversation?.channel === 'telegram';
  const text = h('textarea', { name: 'text', rows: 3, maxlength: 2000, required: true, placeholder: telegram ? `A message to ${name} in Telegram` : `A message to ${name} (they get it by email too)` });
  // Orders can be named only when we know whose they are.
  const orders = telegram && !conversation.telegram?.linked ? [] : (customer?.recentOrders ?? []);
  const order = h('select', { name: 'order' }, h('option', { value: '' }, 'Not about an order'), orders.map((o) => h('option', { value: o.id }, `About order ${o.number}`)));
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          const target = conversation ? { conversation: conversation.id } : { customer: customer.id };
          const message = await api('POST', '/messages', { ...target, text: text.value.trim(), ...(order.value ? { order: order.value } : {}) });
          // Opened from the customer card without a conversation: now there is one.
          if (!query('id')) history.replaceState(null, '', `/staff/conversation?id=${message.conversation}`);
          await redraw();
        });
      },
    },
    h('h3', {}, 'Answer'),
    text,
    orders.length > 0 && order,
    h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Send')),
  );
  return form;
}
