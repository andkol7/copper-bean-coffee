import { api, session, updateStoredUser } from '../api.js';
import { page, requireLogin } from '../layout.js';
import { busy, date, formValues, h, notice, orderTotal, render, statusBadge } from '../ui.js';

// My account: orders, addresses, profile, password. For staff the order list shows every order.
page('My account', async (app) => {
  if (!requireLogin()) return;
  const me = await api('GET', '/users/me');
  updateStoredUser(me);

  render(
    app,
    h('h1', {}, `Hello, ${me.name}`),
    // Staff work with all orders on their own pages; the account keeps the personal parts.
    session.isStaff
      ? notice(h('span', {}, `You are logged in as ${me.role}. Work pages: `, h('a', { href: '/staff/orders' }, 'orders'), ', ', h('a', { href: '/staff/customers' }, 'customers'), me.role === 'admin' ? [', ', h('a', { href: '/staff/team' }, 'staff'), ', ', h('a', { href: '/staff/emails' }, 'emails')] : '', '.'))
      : h('section', { id: 'orders' }, h('h2', {}, 'My orders'), await ordersTable()),
    h('section', { id: 'addresses' }, h('h2', {}, 'Delivery addresses'), await addressesBlock(me)),
    h('section', { id: 'cards' }, h('h2', {}, 'Saved cards'), await cardsBlock()),
    h('section', { id: 'telegram' }, h('h2', {}, 'Telegram'), await telegramBlock()),
    h('section', { id: 'profile', class: 'two-columns' }, profileForm(me), passwordForm(me)),
  );
});

// Linking the account to a chat with the shop's Telegram bot. "Connect" makes a one-time link
// (t.me/<bot>?start=<token>); pressing Start in Telegram links that chat to this account. The page
// then asks every few seconds whether it is linked yet, so it updates by itself.
async function telegramBlock() {
  const box = h('div');
  let waiting = null;

  const draw = async () => {
    clearInterval(waiting);
    const chat = await api('GET', '/telegram/chat');
    if (!chat.bot) {
      render(box, h('p', { class: 'muted' }, 'Telegram is not set up on this server.'));
      return;
    }
    if (chat.linked) {
      render(
        box,
        h('p', {}, 'Linked to ', h('strong', {}, chat.username ? `@${chat.username}` : chat.name), ` since ${date(chat.linkedAt)}. The bot `,h('a', { href: `https://t.me/${chat.bot}`, target: '_blank', rel: 'noopener' }, `@${chat.bot}`), ' knows it is you.'),
        chat.blocked && notice('You have blocked the bot in Telegram, so it cannot write to you. Unblock it and send it any message.', 'warning'),
        // News about orders (paid, shipped, cancelled, refunded) and the shop's answers on the website.
        h('p', {}, h('label', { class: 'inline' },
          h('input', { type: 'checkbox', name: 'telegram-notifications', checked: chat.notifications, onchange: (event) => busy(box, async () => { await api('PATCH', '/telegram/chat', { notifications: event.target.checked }); await draw(); }) }),
          ' Send me news about my orders and the shop\'s answers in Telegram',
        )),
        h('button', { type: 'button', class: 'link danger', onclick: () => confirm('Unlink your Telegram chat from this account?') && busy(box, async () => { await api('DELETE', '/telegram/chat'); await draw(); }) }, 'Unlink Telegram'),
      );
      return;
    }
    const connect = h('button', { type: 'button', onclick: () => busy(box, start) }, 'Connect Telegram');
    render(
      box,
      h('p', {}, 'Link your account to our bot ', h('strong', {}, `@${chat.bot}`), ' to see your orders in Telegram and get news about them there. You can also send /link to the bot and confirm your email there.'),
      h('div', { class: 'button-row' }, connect),
    );
  };

  // A link opened by the page after a request would be stopped by the browser's popup blocker,
  // so the page shows it as a button the person presses.
  const start = async () => {
    const link = await api('POST', '/telegram/links');
    render(
      box,
      h('p', {}, 'Open the bot and press ', h('strong', {}, 'Start'), `. The link works until ${date(link.expiresAt)}, once.`),
      h('div', { class: 'button-row' }, h('a', { class: 'button', href: link.url, target: '_blank', rel: 'noopener' }, 'Open Telegram'), h('button', { type: 'button', class: 'link', onclick: draw }, 'Cancel')),
      h('p', { class: 'muted small' }, 'Waiting for Telegram…'),
    );
    const until = new Date(link.expiresAt).getTime();
    waiting = setInterval(async () => {
      if (Date.now() > until) return draw();
      const chat = await api('GET', '/telegram/chat').catch(() => null);
      if (chat?.linked) draw();
    }, 3000);
  };

  await draw();
  return box;
}

// Cards are saved on Stripe's payment page (the "save" tick); here they can be seen and removed.
// The full number never reaches this shop: Stripe keeps it, we show the brand and last 4 digits.
async function cardsBlock() {
  const box = h('div');
  const draw = async () => {
    const { items } = await api('GET', '/cards');
    if (items.length === 0) {
      render(box, h('p', { class: 'muted' }, 'No saved cards. Tick "save" on the payment page to pay faster next time.'));
      return;
    }
    render(
      box,
      h(
        'table',
        { class: 'table' },
        h(
          'tbody',
          {},
          items.map((card) =>
            h(
              'tr',
              {},
              h('td', {}, `${card.brand} •••• ${card.last4}`),
              h('td', { class: 'muted' }, `expires ${String(card.expMonth).padStart(2, '0')}/${card.expYear}`),
              h(
                'td',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'link',
                    onclick: () => {
                      if (!confirm(`Remove the card ${card.brand} •••• ${card.last4}? Stripe will no longer offer it when you pay.`)) return;
                      busy(box, async () => {
                        await api('DELETE', `/cards/${card.id}`);
                        await draw();
                      });
                    },
                  },
                  'Remove',
                ),
              ),
            ),
          ),
        ),
      ),
    );
  };
  await draw();
  return box;
}

async function ordersTable(pageNumber = 1) {
  const box = h('div');
  const draw = async (n) => {
    const list = await api('GET', `/orders?limit=10&page=${n}`);
    if (list.total === 0) {
      render(box, h('p', { class: 'muted' }, 'No orders yet. ', h('a', { href: '/' }, 'Go shopping')));
      return;
    }
    render(
      box,
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Order'), h('th', {}, 'Date'), h('th', {}, 'Status'), h('th', {}, 'Total'))),
        h(
          'tbody',
          {},
          list.items.map((order) =>
            h(
              'tr',
              {},
              h('td', {}, h('a', { href: `/order?id=${order.id}` }, order.number)),
              h('td', {}, date(order.createdAt)),
              h('td', {}, statusBadge(order.status)),
              h('td', {}, orderTotal(order)),
            ),
          ),
        ),
      ),
      list.pages > 1 &&
        h(
          'div',
          { class: 'pager' },
          h('button', { type: 'button', disabled: n <= 1, onclick: () => draw(n - 1) }, '← Newer'),
          h('span', {}, `Page ${n} of ${list.pages}`),
          h('button', { type: 'button', disabled: n >= list.pages, onclick: () => draw(n + 1) }, 'Older →'),
        ),
    );
  };
  await draw(pageNumber);
  return box;
}

// The recipient is whoever the courier hands the parcel to: usually you, so the name and phone start
// from your profile, but they can be changed (a gift, an order to the office).
async function addressesBlock(me) {
  const box = h('div');
  const list = h('div', { class: 'address-list' });

  const draw = async () => {
    const { items } = await api('GET', '/addresses?limit=50');
    render(
      list,
      items.length === 0
        ? h('p', { class: 'muted' }, 'No addresses yet. Add one to place orders.')
        : items.map((a) =>
            h(
              'div',
              { class: 'panel address' },
              a.label && h('strong', {}, a.label),
              h('p', {}, a.name, h('br'), a.line1, a.line2 ? [h('br'), a.line2] : null, h('br'), `${a.postalCode} ${a.city}, ${a.country}`, h('br'), a.phone),
              h(
                'button',
                {
                  type: 'button',
                  class: 'link danger',
                  onclick: async () => {
                    if (!confirm('Delete this address? Orders already placed keep their own copy.')) return;
                    await api('DELETE', `/addresses/${a.id}`);
                    draw();
                  },
                },
                'Delete',
              ),
            ),
          ),
    );
  };

  const form = h(
    'form',
    {
      class: 'panel grid-form',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          await api('POST', '/addresses', formValues(form));
          form.reset();
          prefill();
          await draw();
        });
      },
    },
    h('h3', {}, 'Add an address'),
    h('label', {}, 'Label (Home, Work…)', h('input', { name: 'label', maxlength: 40 })),
    h('label', {}, "Recipient's full name", h('input', { name: 'name', required: true, maxlength: 100, autocomplete: 'name' })),
    h('label', {}, "Recipient's phone", h('input', { name: 'phone', required: true, placeholder: '+380 67 123 45 67', autocomplete: 'tel' })),
    h('label', {}, 'Street and number', h('input', { name: 'line1', required: true, maxlength: 120 })),
    h('label', {}, 'Apartment, floor (optional)', h('input', { name: 'line2', maxlength: 120 })),
    h('label', {}, 'City', h('input', { name: 'city', required: true, maxlength: 80 })),
    h('label', {}, 'Postal code', h('input', { name: 'postalCode', required: true, maxlength: 20 })),
    h('label', {}, 'Country code', h('input', { name: 'country', required: true, maxlength: 2, placeholder: 'UA' })),
    h('button', { type: 'submit' }, 'Save the address'),
  );

  await draw();
  // Fill the recipient from the profile (again after each save, since reset() empties the form).
  function prefill() {
    form.elements.name.value = me.name ?? '';
    form.elements.phone.value = me.phone ?? '';
  }
  prefill();
  render(box, list, form);
  return box;
}

function profileForm(me) {
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        const values = formValues(form);
        busy(form, async () => {
          const updated = await api('PATCH', '/users/me', { name: values.name, ...(values.phone ? { phone: values.phone } : {}) });
          updateStoredUser(updated);
          form.prepend(notice('Saved.', 'success'));
        });
      },
    },
    h('h3', {}, 'Profile'),
    h('label', {}, 'Email', h('input', { value: me.email, disabled: true })),
    h('label', {}, 'Name', h('input', { name: 'name', value: me.name, required: true, maxlength: 100 })),
    h('label', {}, 'Phone', h('input', { name: 'phone', value: me.phone ?? '', placeholder: '+380 67 123 45 67' })),
    h('button', { type: 'submit' }, 'Save'),
  );
  return form;
}

// An account that came from a guest checkout has no password yet: it sets the first one.
function passwordForm(me) {
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          await api('PATCH', '/users/me', formValues(form));
          // A new password ends every login, this one too: log in again with it.
          session.clear();
          location.href = '/login?next=/account';
        });
      },
    },
    h('h3', {}, me.hasPassword ? 'Change the password' : 'Set a password'),
    !me.hasPassword && h('p', { class: 'muted small' }, 'You log in with email codes. A password lets you log in without waiting for an email.'),
    me.hasPassword && h('label', {}, 'Current password', h('input', { type: 'password', name: 'currentPassword', required: true, autocomplete: 'current-password' })),
    h('label', {}, 'New password (at least 8 characters)', h('input', { type: 'password', name: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
    h('button', { type: 'submit' }, me.hasPassword ? 'Change and log in again' : 'Set and log in again'),
  );
  return form;
}
