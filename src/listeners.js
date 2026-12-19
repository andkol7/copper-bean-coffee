import { events } from './lib/events.js';
import { Address } from './modules/addresses/model.js';
import { OrderEmails } from './modules/email-templates/order-emails.js';
import { HourlyStat } from './modules/hourly-stats/model.js';
import { Message } from './modules/messages/index.js';
import { Note } from './modules/notes/model.js';
import { Session } from './modules/sessions/model.js';
import { TelegramChat } from './modules/telegram/model.js';
import { TelegramNotifications } from './modules/telegram/notifications.js';

// Who reacts to what happens in the shop: one line per reaction, in the order they run (like
// routes.js for requests). The modules that do things only tell (lib/events.js); they never import
// the modules that react. Loaded once by everything that runs the shop's code: app.js (the server
// and the tests), jobs/index.js (npm run job) and the scripts that change data.

// ---------- Orders ----------
events.on('order.created', ({ order }) => HourlyStat.recordOrder(order));
events.on('order.created', OrderEmails.created);
events.on('order.created', ({ order, customer, guestCheckout }) => guestCheckout && Address.keepFromGuestCheckout(order, customer));
events.on('order.status-changed', OrderEmails.statusChanged);
events.on('order.status-changed', TelegramNotifications.statusChanged); // to the linked chat, if news are on
events.on('order.refunded', OrderEmails.refunded);
events.on('order.refunded', TelegramNotifications.refunded);

// ---------- Money ----------
events.on('payment.succeeded', ({ payment, order }) => HourlyStat.recordPayment(payment, order));
events.on('refund.succeeded', ({ refund }) => HourlyStat.recordRefund(refund));

// ---------- People ----------
events.on('customer.created', ({ user }) => HourlyStat.recordCustomer(user));

// A user is deleted: everything personal about them goes first (emitOrFail: all of it, or no deletion).
events.on('user.deleting', ({ user }) => Session.endAllFor(user.id));
events.on('user.deleting', ({ user }) => Address.deleteMany({ user: user.id }));
events.on('user.deleting', ({ user }) => Note.forgetCustomer(user.id)); // what staff wrote about the person
events.on('user.deleting', ({ user }) => Message.forgetCustomer(user.id)); // the conversations with them
events.on('user.deleting', ({ user }) => TelegramChat.forgetUser(user.id)); // their chat is not linked to anybody any more
