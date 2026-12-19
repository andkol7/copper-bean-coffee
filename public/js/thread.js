import { date, h } from './ui.js';

// A conversation drawn as a chat: oldest at the top, the viewer's own side on the right. Used by the
// customer's /messages and the staff conversation page, so both read it the same way.
//   thread(messages, { mine: (m) => boolean, label: (m) => 'Mia from Copper Bean Coffee', extra?: (m) => node })
// Messages come from the API newest first; the thread shows them oldest first.
export function thread(messages, { mine, label, extra = () => null }) {
  if (messages.length === 0) return h('p', { class: 'muted' }, 'No messages yet.');
  return h(
    'div',
    { class: 'thread' },
    [...messages].reverse().map((m) =>
      h(
        'div',
        { class: `msg${mine(m) ? ' mine' : ''}${m.author.type === 'ai' ? ' ai' : ''}` },
        h('div', { class: 'msg-meta muted small' }, label(m), ' · ', date(m.createdAt), m.orderNumber ? ` · about ${m.orderNumber}` : ''),
        h('p', { class: 'msg-text' }, m.text),
        extra(m),
      ),
    ),
  );
}

export const CONVERSATION_LABELS = { open: 'Waiting for us', answered: 'Answered', closed: 'Closed' };
export const conversationBadge = (status) => h('span', { class: `badge conversation-${status}` }, CONVERSATION_LABELS[status] ?? status);

// Who the conversation is with: the customer, or (a Telegram chat nobody is linked to) the name
// Telegram gave. Used by the inbox and the conversation page.
export function personOf(conversation) {
  if (conversation.customer?.name) return conversation.customer.name;
  const tg = conversation.telegram ?? {};
  return tg.name ?? (tg.username ? `@${tg.username}` : 'Telegram user');
}

// Badges for a Telegram conversation: the channel, and whether we know whose chat it is.
export function channelBadges(conversation) {
  if (conversation.channel !== 'telegram') return null;
  return [
    ' ',
    h('span', { class: 'badge telegram' }, 'Telegram'),
    !conversation.telegram?.linked && [' ', h('span', { class: 'badge not-linked' }, 'not linked')],
    conversation.telegram?.blocked && [' ', h('span', { class: 'badge off' }, 'blocked the bot')],
  ];
}
