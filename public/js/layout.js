import { api, logOut, session } from './api.js';
import { cart } from './cart-store.js';
import { h, render } from './ui.js';

// The staff panel: the menu on the left of every /staff/ page. Admin pages only for admins
// (the API refuses their data to others anyway). `also`: pages that belong to the same item,
// e.g. one customer's card is part of Customers.
const STAFF_MENU = [
  { title: 'Work', links: [{ href: '/staff/inbox', label: 'Inbox', count: true, also: ['/staff/conversation'] }, { href: '/staff/orders', label: 'Orders' }, { href: '/staff/customers', label: 'Customers', also: ['/staff/customer'] }, { href: '/staff/reports', label: 'Reports' }] },
  { title: 'Catalog', links: [{ href: '/staff/products', label: 'Products' }, { href: '/staff/shipping', label: 'Shipping' }] },
  { title: 'Admin', admin: true, links: [{ href: '/staff/team', label: 'Staff' }, { href: '/staff/emails', label: 'Emails' }, { href: '/staff/settings', label: 'Settings' }] },
];

// On a /staff/ page, puts the page into a two-column frame: the menu, then the page itself.
// Returns the menu element (drawn by drawHeader, which also knows the inbox count), or null.
function staffFrame() {
  if (!location.pathname.startsWith('/staff/') || !session.isStaff) return null;
  const main = document.getElementById('app');
  const menu = h('aside', { class: 'sidebar', 'aria-label': 'Staff pages' });
  const frame = h('div', { class: 'container staff-frame' });
  main.before(frame);
  frame.append(menu, main);
  main.classList.remove('container');
  return menu;
}

function drawMenu(menu, count) {
  const here = location.pathname.replace(/\.html$/, '');
  const isAdmin = session.user?.role === 'admin';
  render(
    menu,
    STAFF_MENU.filter((group) => !group.admin || isAdmin).map((group) =>
      h(
        'nav',
        { class: 'sidebar-group' },
        h('div', { class: 'sidebar-title' }, group.title),
        group.links.map((link) => {
          const current = here === link.href || link.also?.includes(here);
          return h('a', { href: link.href, class: current ? 'current' : null, 'aria-current': current ? 'page' : null }, link.label, link.count && count());
        }),
      ),
    ),
  );
}

// The header on every page: shop, cart with its count, messages, and log in or the account.
// Messages: a customer sees how many shop messages they have not read; staff see how many
// conversations wait with unread customer messages (the inbox). Staff find their pages in the
// menu on the left of /staff/ pages; the header only has the way in (Inbox).
export function drawHeader(menu = null) {
  const header = document.getElementById('site-header');
  let unread = 0;
  const count = () => unread > 0 && h('span', { class: 'count' }, unread);
  const draw = () => {
    if (menu) drawMenu(menu, count);
    const user = session.user;
    render(
      header,
      h(
        'nav',
        { class: 'container nav' },
        h('a', { href: '/', class: 'brand' }, '☕ Copper Bean Coffee'),
        h(
          'div',
          { class: 'nav-links' },
          h('a', { href: '/' }, 'Shop'),
          h('a', { href: '/cart' }, `Cart (${cart.count()})`),
          // Work pages, only for staff; the server checks the role again on every request.
          session.isStaff && h('a', { href: '/staff/inbox' }, 'Inbox', count()),
          user && !session.isStaff && h('a', { href: '/messages' }, 'Messages', count()),
          user
            ? [
                h('a', { href: '/account' }, user.name, session.isStaff ? ` (${user.role})` : ''),
                h('button', { class: 'link', type: 'button', onclick: async () => { await logOut(); location.href = '/'; } }, 'Log out'),
              ]
            : h('a', { href: `/login?next=${encodeURIComponent(location.pathname + location.search)}` }, 'Log in'),
        ),
      ),
    );
  };
  // The count is asked for after the header is drawn, so a slow answer never holds the page up;
  // a failed one just leaves no number.
  const refresh = async () => {
    unread = 0;
    if (session.user) {
      try {
        unread = session.isStaff
          ? (await api('GET', '/conversations?unread=true&limit=1')).total
          : ((await api('GET', '/conversations')).items[0]?.unreadByCustomer ?? 0);
      } catch {
        unread = 0;
      }
    }
    draw();
  };
  draw();
  refresh();
  window.addEventListener('cart-changed', draw);
  window.addEventListener('messages-changed', refresh); // a page read or wrote messages
  window.addEventListener('storage', refresh); // another tab logged in or out, or changed the cart
}

// For pages that need a logged-in user: sends a guest to the login page and back here afterwards.
export function requireLogin() {
  if (session.get()) return true;
  location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  return false;
}

// For staff pages: a guest goes to log in; a customer (or a manager on an admin page) is told the
// page is not for them. Only the look: the API refuses the data with 403 either way.
export function requireRole(app, roles = ['manager', 'admin']) {
  if (!requireLogin()) return false;
  if (roles.includes(session.user?.role)) return true;
  render(app, h('h1', {}, 'Not for you'), h('p', {}, "This page is for the shop's staff. ",h('a', { href: '/' }, 'Back to the shop')));
  return false;
}

// Every page: the header, then its own content.
export function page(title, start) {
  document.title = `${title} · Copper Bean Coffee`;
  drawHeader(staffFrame());
  start(document.getElementById('app')).catch((err) => {
    // The login ran out and could not be renewed: log in again and come back here.
    if (err.status === 401) {
      session.clear();
      if (requireLogin()) return;
    }
    render(document.getElementById('app'), h('div', { class: 'alert error' }, err.message));
  });
}
