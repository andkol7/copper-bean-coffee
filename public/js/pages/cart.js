import { api, session } from '../api.js';
import { cart } from '../cart-store.js';
import { page } from '../layout.js';
import { busy, h, money, render } from '../ui.js';

// The cart and placing the order: a saved address (logged in) or a typed one (a guest), a shipping
// method that delivers there, and go.
// What is shown here is a preview; the server works out the real prices, delivery cost and total.
page('Cart', async (app) => {
  const draw = async () => {
    const items = cart.items();
    if (items.length === 0) {
      render(app, h('h1', {}, 'Your cart'), h('p', {}, 'The cart is empty. ', h('a', { href: '/' }, 'Go shopping')));
      return;
    }

    const lines = h(
      'table',
      { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Price'), h('th', {}, 'Quantity'), h('th', {}, 'Sum'), h('th'))),
      h(
        'tbody',
        {},
        items.map((item) =>
          h(
            'tr',
            {},
            h('td', {}, h('a', { href: `/product?slug=${encodeURIComponent(item.slug)}` }, item.name)),
            h('td', {}, money(item.priceCents)),
            h(
              'td',
              {},
              h('input', {
                type: 'number',
                min: 0,
                max: 100,
                value: item.quantity,
                class: 'qty',
                'aria-label': `Quantity of ${item.name}`,
                onchange: (event) => {
                  cart.setQuantity(item.product, Number(event.target.value) || 0);
                  draw();
                },
              }),
            ),
            h('td', {}, money(item.priceCents * item.quantity)),
            h('td', {}, h('button', { type: 'button', class: 'link', onclick: () => { cart.remove(item.product); draw(); } }, 'Remove')),
          ),
        ),
      ),
    );

    render(app, h('h1', {}, 'Your cart'), lines, h('p', { class: 'total' }, 'Items: ', h('strong', {}, money(cart.subtotalCents()))), await checkout());
  };

  await draw();
});

// The order form: a logged-in customer picks a saved address, a guest types email and address.
async function checkout() {
  if (!session.get()) return guestForm();

  const { items: addresses } = await api('GET', '/addresses?limit=50');
  if (addresses.length === 0) {
    return h('div', { class: 'panel' }, h('p', {}, 'Add a delivery address first: ', h('a', { href: '/account#addresses' }, 'my addresses'), '.'));
  }

  const addressSelect = h(
    'select',
    { name: 'addressId', required: true },
    addresses.map((a) => h('option', { value: a.id }, `${a.label ? `${a.label}: ` : ''}${a.name}, ${a.line1}, ${a.city}, ${a.country}`)),
  );
  const delivery = shippingPicker(() => addresses.find((a) => a.id === addressSelect.value).country);
  addressSelect.addEventListener('change', delivery.load);
  await delivery.load();

  return orderForm({
    fields: [h('label', {}, 'Address', addressSelect)],
    delivery,
    body: () => ({ addressId: addressSelect.value }),
    done: (order) => `/order?id=${order.id}&placed=1`,
  });
}

// No account needed: the email gets the order's link and the emails; the address is typed here.
// Logging in instead keeps saved addresses and cards, so the option is offered at the top.
function guestForm() {
  const input = (name, label, attrs = {}) => {
    const field = h('input', { name, ...attrs });
    return { field, label: h('label', {}, label, field) };
  };
  const email = input('email', 'Email', { type: 'email', required: true, autocomplete: 'email' });
  const name = input('name', 'Full name', { required: true, maxlength: 100, autocomplete: 'name' });
  const phone = input('phone', 'Phone', { required: true, placeholder: '+380501234567', autocomplete: 'tel' });
  const line1 = input('line1', 'Street and house', { required: true, maxlength: 120, autocomplete: 'address-line1' });
  const line2 = input('line2', 'Apartment (optional)', { maxlength: 120, autocomplete: 'address-line2' });
  const city = input('city', 'City', { required: true, maxlength: 80, autocomplete: 'address-level2' });
  const postalCode = input('postalCode', 'Postal code', { required: true, maxlength: 20, autocomplete: 'postal-code' });
  const country = input('country', 'Country (two letters: UA, US, DE...)', { required: true, maxlength: 2, minlength: 2, value: 'UA', autocomplete: 'country' });

  const delivery = shippingPicker(() => country.field.value.trim().toUpperCase());
  country.field.addEventListener('change', delivery.load);
  delivery.load();

  return orderForm({
    intro: h('p', { class: 'muted' }, 'Order as a guest, or ', h('a', { href: '/login?next=/cart' }, 'log in'), ' to use your saved addresses and cards.'),
    fields: [email.label, name.label, phone.label, line1.label, line2.label, city.label, postalCode.label, country.label],
    delivery,
    body: () => ({
      email: email.field.value.trim(),
      address: {
        name: name.field.value.trim(),
        phone: phone.field.value.trim(),
        line1: line1.field.value.trim(),
        ...(line2.field.value.trim() ? { line2: line2.field.value.trim() } : {}),
        city: city.field.value.trim(),
        postalCode: postalCode.field.value.trim(),
        country: country.field.value.trim().toUpperCase(),
      },
    }),
    // The guest's key to the order goes after #, the same way as in the email's link.
    done: (order) => `/order?id=${order.id}&placed=1#token=${order.guestToken}`,
  });
}

// Delivery depends on the country of the address: only methods that go there are offered.
// Shows the expected total with the same rule the server applies (ShippingMethod.costFor).
function shippingPicker(countryOf) {
  const select = h('select', { name: 'shippingMethodId', required: true });
  const summary = h('div', { class: 'summary' });
  let methods = [];

  const drawSummary = () => {
    const method = methods.find((m) => m.id === select.value);
    const subtotal = cart.subtotalCents();
    const shipping = !method ? 0 : method.freeOverCents != null && subtotal >= method.freeOverCents ? 0 : method.priceCents;
    render(
      summary,
      h('p', {}, 'Items: ', money(subtotal)),
      h('p', {}, 'Delivery: ', method ? (shipping === 0 ? 'free' : money(shipping)) : '—'),
      h('p', { class: 'total' }, 'Total: ', h('strong', {}, money(subtotal + shipping))),
    );
  };

  const load = async () => {
    const country = countryOf();
    methods = /^[A-Z]{2}$/.test(country) ? (await api('GET', `/shipping-methods?country=${country}`)).items : [];
    render(
      select,
      methods.length
        ? methods.map((m) => h('option', { value: m.id }, `${m.name}: ${money(m.priceCents)}${m.freeOverCents != null ? `, free from ${money(m.freeOverCents)}` : ''}`))
        : h('option', { value: '' }, country ? `No delivery to ${country}` : 'Enter the country first'),
    );
    drawSummary();
  };

  select.addEventListener('change', drawSummary);
  return { select, summary, load };
}

// The form both ways share: their own fields, then delivery, note, total and the button.
function orderForm({ intro, fields, delivery, body, done }) {
  const note = h('textarea', { name: 'note', maxlength: 500, rows: 2, placeholder: 'A note for us (optional)' });
  const form = h(
    'form',
    {
      class: 'panel stack',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          const order = await api('POST', '/orders', {
            items: cart.items().map((item) => ({ product: item.product, quantity: item.quantity })),
            ...body(),
            shippingMethodId: delivery.select.value,
            ...(note.value.trim() ? { note: note.value.trim() } : {}),
          });
          cart.clear();
          location.href = done(order);
        });
      },
    },
    h('h2', {}, 'Delivery'),
    intro,
    fields,
    h('label', {}, 'Shipping', delivery.select),
    h('label', {}, 'Note', note),
    delivery.summary,
    h('button', { type: 'submit' }, 'Place the order'),
    h('p', { class: 'muted small' }, 'You pay by card on the next page, on a secure Stripe page.'),
  );
  return form;
}
