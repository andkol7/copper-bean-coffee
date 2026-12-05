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
