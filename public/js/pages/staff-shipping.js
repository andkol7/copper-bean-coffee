import { api } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, errorBox, h, money, notice, render } from '../ui.js';

// /staff/shipping (staff): ways to deliver an order and what they cost. Switching one off is the API's
// DELETE: orders keep a copy of the method they used, so nothing is really deleted.
// Orders already placed keep the price they were made with; a change applies to new orders.
page('Shipping', async (app) => {
  if (!requireRole(app)) return;

  const message = h('div');
  const editor = h('div');
  const results = h('div');

  const countries = (method) => (method.countries.length ? method.countries.join(', ') : 'everywhere');

  const load = async () => {
    const list = await api('GET', '/shipping-methods?active=all&limit=50');
    render(
      results,
      list.items.length === 0
        ? h('p', { class: 'muted' }, 'No shipping methods yet: customers cannot place orders until there is one.')
        : h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Price'), h('th', {}, 'Free from'), h('th', {}, 'Delivers to'), h('th'))),
            h(
              'tbody',
              {},
              list.items.map((method) =>
                h(
                  'tr',
                  { class: method.active ? null : 'inactive' },
                  h('td', {}, method.name, !method.active && [' ', h('span', { class: 'badge off' }, 'off')], method.description && h('div', { class: 'muted small' }, method.description)),
                  h('td', {}, money(method.priceCents)),
                  h('td', {}, method.freeOverCents != null ? money(method.freeOverCents) : '—'),
                  h('td', {}, countries(method)),
                  h(
                    'td',
                    { class: 'row-actions' },
                    h('button', { type: 'button', class: 'link', onclick: () => edit(method) }, 'Edit'),
                    method.active
                      ? h('button', { type: 'button', class: 'link danger', onclick: () => act(() => api('DELETE', `/shipping-methods/${method.id}`), `${method.name} is not offered any more.`) }, 'Switch off')
                      : h('button', { type: 'button', class: 'link', onclick: () => act(() => api('PATCH', `/shipping-methods/${method.id}`, { active: true }), `${method.name} is offered again.`) }, 'Switch on'),
                  ),
                ),
              ),
            ),
          ),
    );
  };

  const act = async (change, done) => {
    render(message);
    try {
      await change();
      render(message, notice(done, 'success'));
    } catch (err) {
      render(message, errorBox(err));
    }
    await load();
  };

  const dollars = (cents) => (cents != null ? (cents / 100).toFixed(2) : null);
  const MONEY = '\\d+(\\.\\d{1,2})?';

  const edit = (method = null) => {
    render(message);
    const inputs = {
      name: h('input', { name: 'name', required: true, maxlength: 80, value: method?.name }),
      description: h('input', { name: 'description', maxlength: 300, placeholder: '2–4 working days', value: method?.description }),
      price: h('input', { name: 'price', required: true, inputmode: 'decimal', pattern: MONEY, placeholder: '4.99', value: dollars(method?.priceCents) }),
      freeOver: h('input', { name: 'freeOver', inputmode: 'decimal', pattern: MONEY, placeholder: 'never free', value: dollars(method?.freeOverCents) }),
      countries: h('input', { name: 'countries', placeholder: 'UA, PL, DE (empty: everywhere)', value: method?.countries.join(', ') }),
      active: h('input', { type: 'checkbox', name: 'active', checked: method ? method.active : true }),
    };

    const form = h(
      'form',
      {
        class: 'panel grid-form',
        onsubmit: (event) => {
          event.preventDefault();
          busy(form, async () => {
            const freeOver = inputs.freeOver.value.trim();
            const body = {
              name: inputs.name.value.trim(),
              description: inputs.description.value.trim(),
              priceCents: Math.round(Number(inputs.price.value) * 100),
              countries: inputs.countries.value.split(/[\s,;]+/).filter(Boolean),
              active: inputs.active.checked,
            };
            // Empty "free from": never free. A new method simply has none; a changed one is told null.
            if (freeOver) body.freeOverCents = Math.round(Number(freeOver) * 100);
            else if (method) body.freeOverCents = null;
            const saved = method ? await api('PATCH', `/shipping-methods/${method.id}`, body) : await api('POST', '/shipping-methods', body);
            render(editor);
            render(message, notice(`${saved.name} is saved. Orders placed before keep their price.`, 'success'));
            await load();
          });
        },
      },
      h('h3', {}, method ? `Edit ${method.name}` : 'New shipping method'),
      h('label', {}, 'Name', inputs.name),
      h('label', {}, 'Description', inputs.description),
      h('label', {}, 'Price, $', inputs.price),
      h('label', {}, 'Free for orders from, $', inputs.freeOver),
      h('label', { class: 'wide' }, 'Countries (two-letter codes)', inputs.countries),
      h('label', { class: 'inline wide' }, inputs.active, 'Offered to customers'),
      h('div', { class: 'button-row wide' }, h('button', { type: 'submit' }, method ? 'Save' : 'Add'), h('button', { type: 'button', class: 'link', onclick: () => render(editor) }, 'Cancel')),
    );
    render(editor, form);
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    inputs.name.focus();
  };

  render(
    app,
    h('div', { class: 'page-head' }, h('h1', {}, 'Shipping'), h('button', { type: 'button', onclick: () => edit() }, '+ New method')),
    h('p', { class: 'muted' }, 'Cheapest first. A customer sees the methods that deliver to the country of their address.'),
    message,
    editor,
    results,
  );
  await load();
});
