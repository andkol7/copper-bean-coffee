import { api, session } from '../api.js';
import { page, requireRole } from '../layout.js';
import { busy, date, errorBox, formValues, h, notice, render } from '../ui.js';

// /staff/team (admin): who works in the shop. Add a manager or an admin, change a role, remove.
// The rules are the server's: only an admin may do this, and nobody changes or deletes themselves.
page('Staff', async (app) => {
  if (!requireRole(app, ['admin'])) return;
  const meId = session.user.id;
  const list = h('div');
  const message = h('div');

  const load = async () => {
    // Staff are users with the role manager or admin; customers are on the Customers page.
    const [managers, admins] = await Promise.all([api('GET', '/users?role=manager&limit=50'), api('GET', '/users?role=admin&limit=50')]);
    const people = [...admins.items, ...managers.items];
    render(
      list,
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Email'), h('th', {}, 'Role'), h('th', {}, 'Since'), h('th'))),
        h('tbody', {}, people.map((person) => row(person))),
      ),
    );
  };

  const row = (person) => {
    const self = person.id === meId;
    const role = h(
      'select',
      {
        'aria-label': `Role of ${person.name}`,
        disabled: self, // the server refuses it too: an admin cannot demote themselves
        onchange: async (event) => {
          const to = event.target.value;
          const label = to === 'customer' ? `Remove ${person.name} from the staff? They keep their account as a customer.` : `Make ${person.name} ${to === 'admin' ? 'an admin' : 'a manager'}?`;
          if (!confirm(label)) {
            event.target.value = person.role;
            return;
          }
          await act(() => api('PATCH', `/users/${person.id}`, { role: to }), `${person.name} is now ${to === 'customer' ? 'a customer' : `${to === 'admin' ? 'an admin' : 'a manager'}`}.`);
        },
      },
      h('option', { value: 'manager' }, 'Manager'),
      h('option', { value: 'admin' }, 'Admin'),
      h('option', { value: 'customer' }, 'Customer (not staff)'),
    );
    role.value = person.role;

    return h(
      'tr',
      {},
      h('td', {}, person.name, self ? h('span', { class: 'muted' }, ' (you)') : null),
      h('td', {}, person.email),
      h('td', {}, role),
      h('td', {}, date(person.createdAt)),
      h(
        'td',
        {},
        !self &&
          h(
            'button',
            {
              type: 'button',
              class: 'link danger',
              onclick: () => {
                if (!confirm(`Delete ${person.name}'s account? They will be logged out everywhere.`)) return;
                act(() => api('DELETE', `/users/${person.id}`), `${person.name} was deleted.`);
              },
            },
            'Delete',
          ),
      ),
    );
  };

  // Runs a change, then shows what happened and reloads the list.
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

  const form = h(
    'form',
    {
      class: 'panel grid-form',
      onsubmit: (event) => {
        event.preventDefault();
        busy(form, async () => {
          const created = await api('POST', '/staff', formValues(form));
          form.reset();
          render(message, notice(`${created.name} can log in now as ${created.role === 'admin' ? 'an admin' : 'a manager'}, with this email and password or with a code by email.`, 'success'));
          await load();
        });
      },
    },
    h('h3', {}, 'Add a member of staff'),
    h('label', {}, 'Name', h('input', { name: 'name', required: true, maxlength: 100 })),
    h('label', {}, 'Email', h('input', { type: 'email', name: 'email', required: true, autocomplete: 'off' })),
    h('label', {}, 'Password (at least 8 characters; they can change it later)', h('input', { type: 'password', name: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
    h('label', {}, 'Role', h('select', { name: 'role' }, h('option', { value: 'manager' }, 'Manager: orders, products, customers'), h('option', { value: 'admin' }, 'Admin: everything, incl. staff and emails'))),
    h('button', { type: 'submit' }, 'Add'),
  );

  render(app, h('h1', {}, 'Staff'), message, list, form);
  await load();
});
