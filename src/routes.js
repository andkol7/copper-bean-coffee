import { addresses } from './modules/addresses/controller.js';
import { addressCreate, addressUpdate } from './modules/addresses/schemas.js';
import { conversations } from './modules/conversations/controller.js';
import { conversationListQuery, conversationUpdate } from './modules/conversations/schemas.js';
import { customers } from './modules/customers/controller.js';
import { reports } from './modules/hourly-stats/controller.js';
import { salesReportQuery } from './modules/hourly-stats/schemas.js';
import { customerListQuery } from './modules/customers/schemas.js';
import { messages } from './modules/messages/controller.js';
import { messageCreate, messageListQuery } from './modules/messages/schemas.js';
import { notes } from './modules/notes/controller.js';
import { noteCreate, noteListQuery, noteUpdate } from './modules/notes/schemas.js';
import { orders } from './modules/orders/controller.js';
import { cards } from './modules/payment-accounts/controller.js';
import { cardParams } from './modules/payment-accounts/schemas.js';
import { orderCreate, orderListQuery, orderStatusChange } from './modules/orders/schemas.js';
import { emailTemplates } from './modules/email-templates/controller.js';
import { emailTemplateCreate, emailTemplateUpdate } from './modules/email-templates/schemas.js';
import { otp } from './modules/otp/controller.js';
import { payments, refunds, transactions } from './modules/transactions/controller.js';
import { paymentCreate, refundCreate, transactionListQuery } from './modules/transactions/schemas.js';
import { otpRequest } from './modules/otp/schemas.js';
import { products } from './modules/products/controller.js';
import { productCreate, productListQuery, productUpdate } from './modules/products/schemas.js';
import { requestLogs } from './modules/request-logs/controller.js';
import { requestLogListQuery } from './modules/request-logs/schemas.js';
import { settingsController } from './modules/settings/controller.js';
import { settingsUpdate } from './modules/settings/schemas.js';
import { sessions } from './modules/sessions/controller.js';
import { stripeEvents } from './modules/stripe-events/controller.js';
import { sessionCreate, sessionDelete } from './modules/sessions/schemas.js';
import { shippingMethods } from './modules/shipping/controller.js';
import { shippingCreate, shippingListQuery, shippingUpdate } from './modules/shipping/schemas.js';
import { telegram } from './modules/telegram/controller.js';
import { telegramChatUpdate } from './modules/telegram/schemas.js';
import { me, users } from './modules/users/controller.js';
import { meUpdate, staffCreate, userListQuery, userRegister, userUpdate } from './modules/users/schemas.js';

// Every route of the app in one list. router.js turns each entry into an Express route.
//
// An entry: { method, path, rateLimit?, auth?, validate?, handler }
//   method    - 'get' | 'post' | 'patch' | 'delete'
//   path      - full URL path, e.g. '/api/v1/products/:idOrSlug'
//   rateLimit - per-IP request limit by name from settings.rateLimits ('login', 'otp', 'register', 'order', 'message')
//   auth      - who may call it: 'user' (anyone logged in), 'staff' (manager, admin), 'admin',
//               or 'optional' (a guest or anyone logged in; req.user is set only if a token came);
//               no auth = public. The caller (a User) is then in req.user.
//   validate  - optional zod schemas { params?, query?, body? }; the request is checked before
//               the handler runs and the checked data is in req.valid. Required for writes.
//   handler   - async controller function (req, res); small ones like /health live right here
//
// One route per line, so the whole API reads as a table. Order matters where paths overlap:
// /users/me must come before /users/:id.

// Used by Render health checks. The database is connected by server.js before the app starts
// listening, so answering at all means the app is up.
const health = async (req, res) => res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });

export const routes = [
  { method: 'get', path: '/health', handler: health },

  // ---------- Auth ----------
  { method: 'post', path: '/api/v1/auth/otp', rateLimit: 'otp', validate: { body: otpRequest }, handler: otp.create },
  { method: 'post', path: '/api/v1/auth/sessions', rateLimit: 'login', validate: { body: sessionCreate }, handler: sessions.create },
  { method: 'delete', path: '/api/v1/auth/sessions', validate: { body: sessionDelete }, handler: sessions.remove },

  // ---------- Users ----------
  { method: 'post', path: '/api/v1/users', rateLimit: 'register', validate: { body: userRegister }, handler: users.create },
  { method: 'get', path: '/api/v1/users/me', auth: 'user', handler: me.get },
  { method: 'patch', path: '/api/v1/users/me', auth: 'user', validate: { body: meUpdate }, handler: me.update },
  { method: 'get', path: '/api/v1/users', auth: 'admin', validate: { query: userListQuery }, handler: users.list },
  { method: 'get', path: '/api/v1/users/:id', auth: 'admin', handler: users.get },
  { method: 'patch', path: '/api/v1/users/:id', auth: 'admin', validate: { body: userUpdate }, handler: users.update },
  { method: 'delete', path: '/api/v1/users/:id', auth: 'admin', handler: users.remove },
  { method: 'post', path: '/api/v1/staff', auth: 'admin', validate: { body: staffCreate }, handler: users.create },

  // ---------- Products ----------
  { method: 'get', path: '/api/v1/products', auth: 'optional', validate: { query: productListQuery }, handler: products.list },
  { method: 'get', path: '/api/v1/products/:idOrSlug', auth: 'optional', handler: products.get },
  { method: 'post', path: '/api/v1/products', auth: 'staff', validate: { body: productCreate }, handler: products.create },
  { method: 'patch', path: '/api/v1/products/:idOrSlug', auth: 'staff', validate: { body: productUpdate }, handler: products.update },
  { method: 'delete', path: '/api/v1/products/:idOrSlug', auth: 'staff', handler: products.remove },

  // ---------- Addresses (each user's own) ----------
  { method: 'get', path: '/api/v1/addresses', auth: 'user', handler: addresses.list },
  { method: 'post', path: '/api/v1/addresses', auth: 'user', validate: { body: addressCreate }, handler: addresses.create },
  { method: 'get', path: '/api/v1/addresses/:id', auth: 'user', handler: addresses.get },
  { method: 'patch', path: '/api/v1/addresses/:id', auth: 'user', validate: { body: addressUpdate }, handler: addresses.update },
  { method: 'delete', path: '/api/v1/addresses/:id', auth: 'user', handler: addresses.remove },

  // ---------- Shipping methods ----------
  { method: 'get', path: '/api/v1/shipping-methods', auth: 'optional', validate: { query: shippingListQuery }, handler: shippingMethods.list },
  { method: 'post', path: '/api/v1/shipping-methods', auth: 'staff', validate: { body: shippingCreate }, handler: shippingMethods.create },
  { method: 'patch', path: '/api/v1/shipping-methods/:id', auth: 'staff', validate: { body: shippingUpdate }, handler: shippingMethods.update },
  { method: 'delete', path: '/api/v1/shipping-methods/:id', auth: 'staff', handler: shippingMethods.remove },

  // ---------- Orders (customers: their own; staff: all; a guest: by the guest link's token) ----------
  { method: 'post', path: '/api/v1/orders', rateLimit: 'order', auth: 'optional', validate: { body: orderCreate }, handler: orders.create },
  { method: 'get', path: '/api/v1/orders', auth: 'user', validate: { query: orderListQuery }, handler: orders.list },
  { method: 'get', path: '/api/v1/orders/:id', auth: 'optional', handler: orders.get },
  { method: 'patch', path: '/api/v1/orders/:id', auth: 'user', validate: { body: orderStatusChange }, handler: orders.update },

  // ---------- Customers (CRM, read only: users with the role customer, with their order stats) ----------
  { method: 'get', path: '/api/v1/customers', auth: 'staff', validate: { query: customerListQuery }, handler: customers.list },
  { method: 'get', path: '/api/v1/customers/:id', auth: 'staff', handler: customers.get },

  // ---------- Conversations: one per customer, with the shop (staff and, in phase 5, the AI) ----------
  { method: 'get', path: '/api/v1/conversations', auth: 'user', validate: { query: conversationListQuery }, handler: conversations.list },
  { method: 'get', path: '/api/v1/conversations/:id', auth: 'user', handler: conversations.get },
  { method: 'patch', path: '/api/v1/conversations/:id', auth: 'user', validate: { body: conversationUpdate }, handler: conversations.update },
  { method: 'get', path: '/api/v1/messages', auth: 'user', validate: { query: messageListQuery }, handler: messages.list },
  { method: 'post', path: '/api/v1/messages', auth: 'user', rateLimit: 'message', validate: { body: messageCreate }, handler: messages.create },

  // ---------- Reports (staff): money by the hour it moved, counted as things happen ----------
  { method: 'get', path: '/api/v1/reports/sales', auth: 'staff', validate: { query: salesReportQuery }, handler: reports.sales },

  // ---------- Notes about customers (staff only; the customer never sees them) ----------
  { method: 'get', path: '/api/v1/notes', auth: 'staff', validate: { query: noteListQuery }, handler: notes.list },
  { method: 'post', path: '/api/v1/notes', auth: 'staff', validate: { body: noteCreate }, handler: notes.create },
  { method: 'patch', path: '/api/v1/notes/:id', auth: 'staff', validate: { body: noteUpdate }, handler: notes.update },
  { method: 'delete', path: '/api/v1/notes/:id', auth: 'staff', handler: notes.remove },

  // ---------- Request log (admin) ----------
  { method: 'get', path: '/api/v1/request-logs', auth: 'admin', validate: { query: requestLogListQuery }, handler: requestLogs.list },

  // ---------- Shop settings (admin): limits, links and texts; one object, changes apply at once ----------
  { method: 'get', path: '/api/v1/settings', auth: 'admin', handler: settingsController.get },
  { method: 'patch', path: '/api/v1/settings', auth: 'admin', validate: { body: settingsUpdate }, handler: settingsController.update },

  // ---------- Email templates (admin) ----------
  { method: 'get', path: '/api/v1/email-templates', auth: 'admin', handler: emailTemplates.list },
  { method: 'post', path: '/api/v1/email-templates', auth: 'admin', validate: { body: emailTemplateCreate }, handler: emailTemplates.create },
  { method: 'get', path: '/api/v1/email-templates/:key', auth: 'admin', handler: emailTemplates.get },
  { method: 'patch', path: '/api/v1/email-templates/:key', auth: 'admin', validate: { body: emailTemplateUpdate }, handler: emailTemplates.update },
  { method: 'delete', path: '/api/v1/email-templates/:key', auth: 'admin', handler: emailTemplates.remove },

  // ---------- Telegram: my account's chat with the bot, and the bot's webhook ----------
  { method: 'get', path: '/api/v1/telegram/chat', auth: 'user', handler: telegram.myChat },
  { method: 'patch', path: '/api/v1/telegram/chat', auth: 'user', validate: { body: telegramChatUpdate }, handler: telegram.updateMyChat },
  { method: 'delete', path: '/api/v1/telegram/chat', auth: 'user', handler: telegram.unlinkMyChat },
  { method: 'post', path: '/api/v1/telegram/links', auth: 'user', handler: telegram.createLink },
  // Telegram's updates: no login, proven by the secret Telegram sends back in a header (lib/telegram.js).
  { method: 'post', path: '/api/v1/telegram/webhook', handler: telegram.receive },

  // ---------- Payments (Stripe) ----------
  { method: 'post', path: '/api/v1/payments', auth: 'optional', validate: { body: paymentCreate }, handler: payments.create },
  { method: 'get', path: '/api/v1/cards', auth: 'user', handler: cards.myCards },
  { method: 'delete', path: '/api/v1/cards/:id', auth: 'user', validate: { params: cardParams }, handler: cards.forgetCard },
  // Stripe's webhook: no login, proven by Stripe's signature instead (see lib/stripe.js).
  { method: 'post', path: '/api/v1/stripe/webhook', handler: stripeEvents.receive },
  { method: 'post', path: '/api/v1/refunds', auth: 'admin', validate: { body: refundCreate }, handler: refunds.create },
  { method: 'get', path: '/api/v1/transactions', auth: 'user', validate: { query: transactionListQuery }, handler: transactions.list },
];
