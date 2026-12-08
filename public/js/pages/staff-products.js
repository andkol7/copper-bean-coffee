import { api } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, errorBox, h, money, notice, render } from '../ui.js';

// /staff/products (staff): the catalog, hidden products included. Add a product, edit one, hide it
// from the shop or show it again. Hiding is the API's DELETE: a product that was ever ordered must
// stay readable in old orders, so it is never really deleted. Filters live in the URL.
const CATEGORIES = { coffee: 'Coffee', tea: 'Tea', equipment: 'Equipment' };
const SHOWN = { true: 'In the shop', false: 'Hidden', all: 'All' };

page('Products', async (app) => {
  if (!requireRole(app)) return;

  const params = new URLSearchParams(location.search);
  const state = { q: params.get('q') ?? '', category: params.get('category') ?? '', active: params.get('active') ?? 'all', page: Number(params.get('page') ?? 1) };

  const q = h('input', { type: 'search', name: 'q', placeholder: 'Search by name or description', value: state.q });
  const category = h('select', { name: 'category' }, h('option', { value: '' }, 'All categories'), Object.entries(CATEGORIES).map(([value, label]) => h('option', { value }, label)));
  category.value = state.category;
  const active = h('select', { name: 'active' }, Object.entries(SHOWN).map(([value, label]) => h('option', { value }, label)));
  active.value = state.active;

  const message = h('div');
  const editor = h('div');
  const results = h('div');

  const load = async () => {
    const query = new URLSearchParams({ limit: 20, page: state.page, active: state.active, sort: state.q ? 'relevance' : 'name' });
    for (const key of ['q', 'category']) if (state[key]) query.set(key, state[key]);
    const shown = new URLSearchParams(query);
    for (const key of ['limit', 'sort']) shown.delete(key);
    if (state.page === 1) shown.delete('page');
    if (state.active === 'all') shown.delete('active');
    history.replaceState(null, '', shown.toString() ? `?${shown}` : location.pathname);

    const list = await api('GET', `/products?${query}`);
    render(
      results,
      h('p', { class: 'muted' }, `${list.total} product${list.total === 1 ? '' : 's'}`),
      list.total > 0 &&
        h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Category'), h('th', {}, 'Price'), h('th', {}, 'Stock'), h('th'))),
          h('tbody', {}, list.items.map(row)),
        ),
      list.pages > 1 &&
        h(
          'div',
          { class: 'pager' },
          h('button', { type: 'button', disabled: list.page <= 1, onclick: () => go(list.page - 1) }, '← Back'),
          h('span', {}, `Page ${list.page} of ${list.pages}`),
          h('button', { type: 'button', disabled: list.page >= list.pages, onclick: () => go(list.page + 1) }, 'Next →'),
        ),
    );
  };
  const go = (n) => {
    state.page = n;
    load();
  };

  const row = (product) =>
    h(
      'tr',
      { class: product.active ? null : 'inactive' },
      h('td', {}, h('a', { href: `/product?slug=${encodeURIComponent(product.slug)}` }, product.name), !product.active && [' ', h('span', { class: 'badge off' }, 'hidden')]),
      h('td', {}, CATEGORIES[product.category] ?? product.category),
      h('td', {}, money(product.priceCents)),
      h('td', { class: product.stock === 0 ? 'low-stock' : null }, product.stock === 0 ? 'sold out' : product.stock),
      h(
        'td',
        { class: 'row-actions' },
        h('button', { type: 'button', class: 'link', onclick: () => edit(product) }, 'Edit'),
        product.active
          ? h('button', { type: 'button', class: 'link danger', onclick: () => act(() => api('DELETE', `/products/${product.id}`), `${product.name} is hidden from the shop. Old orders still show it.`) }, 'Hide')
          : h('button', { type: 'button', class: 'link', onclick: () => act(() => api('PATCH', `/products/${product.id}`, { active: true }), `${product.name} is in the shop again.`) }, 'Show again'),
      ),
    );

  // Runs a change, says what happened, and reloads the list.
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

  // The form for a new product (no argument) or for changing one.
  const edit = (product = null) => {
    render(message);
    const field = (label, input, wide = false) => h('label', { class: wide ? 'wide' : null }, label, input);
    const inputs = {
      name: h('input', { name: 'name', required: true, maxlength: 120, value: product?.name }),
      slug: h('input', { name: 'slug', maxlength: 80, pattern: '[a-z0-9]+(-[a-z0-9]+)*', placeholder: 'made from the name', value: product?.slug }),
      category: h('select', { name: 'category' }, Object.entries(CATEGORIES).map(([value, label]) => h('option', { value }, label))),
      price: h('input', { name: 'price', required: true, inputmode: 'decimal', pattern: '\\d+(\\.\\d{1,2})?', placeholder: '14.50', value: product ? (product.priceCents / 100).toFixed(2) : null }),
      stock: h('input', { type: 'number', name: 'stock', min: 0, step: 1, value: product?.stock ?? 0 }),
      imageUrl: h('input', { type: 'url', name: 'imageUrl', placeholder: 'https://…', value: product?.imageUrl }),
      description: h('textarea', { name: 'description', rows: 4, maxlength: 2000 }, product?.description ?? ''),
      active: h('input', { type: 'checkbox', name: 'active', checked: product ? product.active : true }),
    };
    inputs.category.value = product?.category ?? 'coffee';

    const form = h(
      'form',
      {
        class: 'panel grid-form',
        onsubmit: (event) => {
          event.preventDefault();
          busy(form, async () => {
            const body = {
              name: inputs.name.value.trim(),
              category: inputs.category.value,
              priceCents: Math.round(Number(inputs.price.value) * 100),
              stock: Number(inputs.stock.value || 0),
              description: inputs.description.value.trim(),
              active: inputs.active.checked,
            };
            // Empty means "leave it": the server makes a slug from the name, and an image is optional.
            if (inputs.slug.value.trim()) body.slug = inputs.slug.value.trim();
            if (inputs.imageUrl.value.trim()) body.imageUrl = inputs.imageUrl.value.trim();
            const saved = product ? await api('PATCH', `/products/${product.id}`, body) : await api('POST', '/products', body);
            render(editor);
            render(message, notice(product ? `${saved.name} is saved.` : `${saved.name} is added (/${saved.slug}).`, 'success'));
            await load();
          });
        },
      },
      h('h3', {}, product ? `Edit ${product.name}` : 'New product'),
      field('Name', inputs.name),
      field('Slug (the address: /product?slug=…)', inputs.slug),
      field('Category', inputs.category),
      field('Price, $', inputs.price),
      field('In stock', inputs.stock),
      field('Image (https)', inputs.imageUrl),
      field('Description', inputs.description, true),
      h('label', { class: 'inline wide' }, inputs.active, 'Shown in the shop'),
      h('div', { class: 'button-row wide' }, h('button', { type: 'submit' }, product ? 'Save' : 'Add'), h('button', { type: 'button', class: 'link', onclick: () => render(editor) }, 'Cancel')),
    );
    render(editor, form);
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    inputs.name.focus();
  };

  const filters = h(
    'form',
    {
      class: 'filters',
      onsubmit: (event) => {
        event.preventDefault();
        Object.assign(state, { q: q.value.trim(), category: category.value, active: active.value, page: 1 });
        load();
      },
    },
    q,
    category,
    active,
    h('button', { type: 'submit' }, 'Filter'),
  );
  category.addEventListener('change', () => filters.requestSubmit());
  active.addEventListener('change', () => filters.requestSubmit());

  render(
    app,
    h('div', { class: 'page-head' }, h('h1', {}, 'Products'), h('button', { type: 'button', onclick: () => edit() }, '+ New product')),
    message,
    editor,
    filters,
    results,
  );
  await load();
});
