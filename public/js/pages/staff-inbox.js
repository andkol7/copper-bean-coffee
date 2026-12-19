import { api } from '../api.js';
import { page, requireRole } from '../layout.js';
import { date, h, render } from '../ui.js';
import { CONVERSATION_LABELS as STATUS_LABELS, channelBadges, conversationBadge, personOf } from '../thread.js';

// /staff/inbox: every conversation (website and Telegram), latest message first. By default the
// ones waiting for an answer (open). Filters live in the URL: ?status=open&assignee=me&channel=telegram
page('Inbox', async (app) => {
  if (!requireRole(app)) return;

  const params = new URLSearchParams(location.search);
  const state = { status: params.get('status') ?? 'open', assignee: params.get('assignee') ?? '', channel: params.get('channel') ?? '', page: Number(params.get('page') ?? 1) };

  const status = h('select', { name: 'status' }, h('option', { value: 'all' }, 'All'), Object.entries(STATUS_LABELS).map(([value, label]) => h('option', { value }, label)));
  status.value = state.status;
  const assignee = h('select', { name: 'assignee' }, h('option', { value: '' }, 'Anybody'), h('option', { value: 'me' }, 'Mine'), h('option', { value: 'none' }, 'Nobody yet'));
  assignee.value = state.assignee;
  const channel = h('select', { name: 'channel' }, h('option', { value: '' }, 'Website and Telegram'), h('option', { value: 'site' }, 'Website'), h('option', { value: 'telegram' }, 'Telegram'));
  channel.value = state.channel;
  const results = h('div');

  const load = async () => {
    const query = new URLSearchParams({ limit: 20, page: state.page });
    if (state.status !== 'all') query.set('status', state.status);
    if (state.assignee) query.set('assignee', state.assignee);
    if (state.channel) query.set('channel', state.channel);
    const shown = new URLSearchParams(query);
    shown.delete('limit');
    if (state.status === 'all') shown.set('status', 'all');
    if (state.page === 1) shown.delete('page');
    history.replaceState(null, '', `?${shown}`);

    const list = await api('GET', `/conversations?${query}`);
    render(
      results,
      h('p', { class: 'muted' }, `${list.total} conversation${list.total === 1 ? '' : 's'}`),
      list.total > 0 &&
        h(
          'table',
          { class: 'table inbox' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Customer'), h('th', {}, 'Last message'), h('th', {}, 'When'), h('th', {}, 'Status'), h('th', {}, 'Looked after by'))),
          h(
            'tbody',
            {},
            list.items.map((c) =>
              h(
                'tr',
                { class: c.unreadByStaff > 0 ? 'unread' : '' },
                h('td', {}, h('a', { href: `/staff/conversation?id=${c.id}` }, personOf(c)), c.customer?.guest && h('span', { class: 'muted small' }, ' (guest)'), channelBadges(c), c.unreadByStaff > 0 && [' ', h('span', { class: 'badge new' }, `${c.unreadByStaff} new`)]),
                h('td', {}, c.lastMessage ? [h('span', { class: 'muted' }, `${c.lastMessage.authorType === 'customer' ? personOf(c) : c.lastMessage.authorName}: `), c.lastMessage.text] : '—'),
                h('td', {}, c.lastMessageAt ? date(c.lastMessageAt) : '—'),
                h('td', {}, conversationBadge(c.status)),
                h('td', {}, c.assigneeName ?? h('span', { class: 'muted' }, 'nobody')),
              ),
            ),
          ),
        ),
      list.pages > 1 &&
        h(
          'div',
          { class: 'button-row' },
          state.page > 1 && h('button', { type: 'button', onclick: () => go(state.page - 1) }, '← Newer'),
          state.page < list.pages && h('button', { type: 'button', onclick: () => go(state.page + 1) }, 'Older →'),
        ),
    );
  };
  const go = (n) => {
    state.page = n;
    load();
  };

  for (const select of [status, assignee, channel]) {
    select.addEventListener('change', () => {
      Object.assign(state, { status: status.value, assignee: assignee.value, channel: channel.value, page: 1 });
      load();
    });
  }

  render(app, h('h1', {}, 'Inbox'), h('div', { class: 'filters' }, h('label', {}, 'Status', status), h('label', {}, 'Looked after by', assignee), h('label', {}, 'Channel', channel)), results);
  await load();
});
