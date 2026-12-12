import { api } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, h, notice, render } from '../ui.js';

// /staff/settings (admin): every shop setting, drawn from what the API describes, so a new setting in
// the code shows up here without changing this page. A section is a panel that opens; each value shows
// whether it was changed, its default and a button to go back to it. Saving a section sends only the
// values that differ from what they are now; the server checks them and applies them at once.
const TITLES = {
  otp: 'Login codes',
  rateLimits: 'Request limits',
  passwordLock: 'Wrong passwords',
  orders: 'Orders',
  customers: 'Customer card',
  requestLogs: 'Request log',
  links: 'Website links',
  payments: 'Payments',
  reports: 'Reports',
  addresses: 'Addresses',
  telegram: 'Telegram',
  bot: 'Telegram bot texts',
  messages: 'Texts and messages',
};

// unpaidExpireMinutes -> "Unpaid expire minutes"
function words(key) {
  const text = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
}

function getIn(object, path) {
  return path.reduce((value, key) => value?.[key], object);
}

function setIn(object, path, value) {
  let target = object;
  for (const key of path.slice(0, -1)) target = target[key] ??= {};
  target[path.at(-1)] = value;
  return object;
}

const placeholdersOf = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([match]) => match))];
const shown = (value) => (typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value));

page('Settings', async (app) => {
  if (!requireRole(app, ['admin'])) return;

  let data = await api('GET', '/settings');
  const open = new Set(); // sections the admin opened, kept open when the page is drawn again

  const draw = (flash = null) => {
    render(
      app,
      h('h1', {}, 'Settings'),
      h('p', { class: 'muted' }, 'How the shop behaves: limits, links and the short texts it shows or sends. A change applies at once, without a deploy. Email texts are on the Emails page.'),
      flash,
      Object.keys(data.defaults).map(section),
    );
  };

  // PATCH, then draw the page again with what the server answered.
  const save = async (changes, done) => {
    data = await api('PATCH', '/settings', changes);
    draw(notice(done, 'success'));
  };

  const section = (name) => {
    const inputs = []; // { path, input, kind }
    const changedHere = countLeaves(data.changed[name]);

    const field = (path) => {
      const value = getIn(data.values, path);
      const fallback = getIn(data.defaults, path);
      if (fallback !== null && typeof fallback === 'object') {
        return h('div', {}, h('div', { class: 'setting-group-title' }, words(path.at(-1))), Object.keys(fallback).map((key) => field([...path, key])));
      }
      const kind = typeof fallback;
      const id = `setting-${path.join('-')}`;
      let input;
      if (kind === 'boolean') input = h('input', { type: 'checkbox', id, checked: value });
      else if (kind === 'number') input = h('input', { type: 'number', id, min: 1, step: 1, required: true, value });
      else if (fallback.length > 50) input = h('textarea', { id, rows: 2, required: true, maxlength: 1000 }, value);
      else input = h('input', { id, required: true, maxlength: 1000, value });
      inputs.push({ path, input, kind });

      const changed = getIn(data.changed, path) !== undefined;
      const tags = kind === 'string' ? placeholdersOf(fallback) : [];
      return h(
        'div',
        { class: `setting${changed ? ' changed' : ''}` },
        kind === 'boolean' ? h('label', { class: 'inline', for: id }, input, words(path.at(-1))) : [h('label', { for: id }, words(path.at(-1))), input],
        (changed || tags.length > 0) &&
          h(
            'div',
            { class: 'setting-help muted small' },
            tags.length > 0 && h('span', {}, 'Fills in: ', tags.map((tag) => h('code', {}, tag)).flatMap((tag, i) => (i ? [' ', tag] : [tag]))),
            changed && h('span', {}, `Default: ${shown(fallback)}`),
            changed && h('button', { type: 'button', class: 'link', onclick: () => save(setIn({}, path, null), `${words(path.at(-1))} is back to the default.`).catch((err) => draw(notice(err.message, 'error'))) }, 'Use the default'),
          ),
      );
    };

    const form = h(
      'form',
      {
        class: 'stack',
        onsubmit: (event) => {
          event.preventDefault();
          busy(form, async () => {
            const changes = {};
            for (const { path, input, kind } of inputs) {
              const value = kind === 'boolean' ? input.checked : kind === 'number' ? Number(input.value) : input.value.trim();
              if (value !== getIn(data.values, path)) setIn(changes, path, value);
            }
            if (Object.keys(changes).length === 0) return draw(notice(`${TITLES[name] ?? words(name)}: nothing was changed.`));
            await save(changes, `${TITLES[name] ?? words(name)} saved.`);
          });
        },
      },
      Object.keys(data.defaults[name]).map((key) => field([name, key])),
      h('div', { class: 'button-row' }, h('button', { type: 'submit' }, 'Save'), changedHere > 0 && h('button', { type: 'button', class: 'link', onclick: () => confirm(`Put every value in ${TITLES[name] ?? words(name)} back to its default?`) && save({ [name]: null }, `${TITLES[name] ?? words(name)} is back to the defaults.`).catch((err) => draw(notice(err.message, 'error'))) },'All back to the defaults')),
    );

    const panel = h(
      'details',
      { class: 'panel settings-section', open: open.has(name), 'data-section': name },
      h('summary', {}, TITLES[name] ?? words(name), changedHere > 0 && h('span', { class: 'badge' }, `${changedHere} changed`)),
      h('p', { class: 'muted small' }, data.about[name]),
      form,
    );
    panel.addEventListener('toggle', () => (panel.open ? open.add(name) : open.delete(name)));
    return panel;
  };

  draw();
});

// How many values in a part of the changes: { login: { max: 3 }, otp: { max: 2 } } -> 2.
function countLeaves(value) {
  if (value === null || typeof value !== 'object') return value === undefined ? 0 : 1;
  return Object.values(value).reduce((sum, inner) => sum + countLeaves(inner), 0);
}
