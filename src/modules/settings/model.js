import { SettingCollection } from './schema.js';
import { BaseModel } from '../../lib/BaseModel.js';
import { config } from '../../config.js';
import { render } from '../../lib/template.js';

// Shop settings: limits and short messages. One object for the whole app.
// Email texts are not here: they are records of their own (modules/email-templates).
//
// Not the same as src/config.js: config is about the environment (database URL, secrets) and
// comes from .env; settings are about how the shop behaves and are stored in the database,
// so an admin can change them from the CRM without a deploy.
//
// Defaults live here. The database keeps only what an admin changed, and load() lays that
// over the defaults. Texts are templates: {name}, {code} etc. are filled in by render().
//
//   import { settings } from '../settings/model.js';
//   settings.otp.maxAttempts
//   settings.message('otpCooldown', { seconds: 42 })

const DEFAULTS = {
  otp: {
    ttlMinutes: 10,
    maxAttempts: 5,
    resendCooldownSeconds: 60,
  },
  // Requests per IP address, for routes with a `rateLimit` field in routes.js.
  // `max` applies at once after a change; `windowMinutes` on the next restart.
  rateLimits: {
    login: { windowMinutes: 15, max: 10 },
    otp: { windowMinutes: 60, max: 5 },
    register: { windowMinutes: 60, max: 10 },
    order: { windowMinutes: 60, max: 20 },
    message: { windowMinutes: 10, max: 30 },
  },
  // Wrong passwords per email. After maxFailures, logging in with a password is closed for
  // that email for lockMinutes after the last failure; logging in with an email code still works,
  // so an attacker cannot lock the real user out.
  passwordLock: {
    maxFailures: 5,
    lockMinutes: 15,
  },
  // Order numbers are prefix + a counting number: CB-1001, CB-1002...
  // An order that is not paid within unpaidExpireMinutes is cancelled and its stock goes back
  // on the shelf (checked every sweepMinutes). Without this, anybody could empty the shop by
  // placing orders and never paying.
  orders: {
    numberPrefix: 'CB-',
    numberStart: 1001,
    unpaidExpireMinutes: 60,
    sweepMinutes: 5,
  },
  // The customer card in the CRM shows this many latest orders.
  customers: {
    recentOrders: 5,
    // The card: how many products in "what they bought", and how many events in the timeline.
    topProducts: 10,
    timelineEvents: 30,
  },
  // The request log (collection requestlogs): every API request, kept keepDays days.
  requestLogs: {
    enabled: true,
    keepDays: 14,
  },
  // Addresses of the website's pages, for emails and for the Stripe return pages when a client
  // does not send its own. {appUrl} is APP_URL from .env. Changing the site's pages is a change here,
  // not in the code.
  links: {
    order: '{appUrl}/order?id={orderId}',
    // A guest order: the token is after # so it never reaches a server log or another site.
    guestOrder: '{appUrl}/order?id={orderId}#token={token}',
    paymentSuccess: '{appUrl}/order?id={orderId}&payment=success',
    paymentCancelled: '{appUrl}/order?id={orderId}&payment=cancelled',
    // Where a customer reads and answers the shop's messages (the link in every message email).
    messages: '{appUrl}/messages',
  },
  // Payments: how often the job reconcile-payments asks Stripe about payments still open, in case a
  // webhook was lost (or the server was down when it came).
  payments: {
    reconcileMinutes: 5,
  },
  // Sales reports (module hourly-stats). One record per UTC hour, added to as things happen; the
  // browser makes its own days of them. A report covers at most maxDays days and lists the
  // topProducts best sellers.
  reports: {
    maxDays: 366,
    topProducts: 10,
  },
  // How many saved addresses one customer may keep.
  addresses: {
    maxPerUser: 10,
  },
  messages: {
    // The same answer whether the email is registered or not, so it cannot be used
    // to find out who has an account.
    otpCodeSent: 'If this email is registered, a login code has been sent to it.',
    otpCooldown: 'Wait {seconds} s before asking for a new code',
    // One message for a wrong email, password or code: never say which part was wrong.
    loginFailed: 'Wrong email, password or code',
    sessionExpired: 'Your session has expired, please log in again',
    tooManyRequests: 'Too many requests, please try again later',
    passwordLocked: 'Too many wrong passwords. Log in with a code from your email, or try again in {minutes} min',
    authRequired: 'Please log in first',
    forbidden: 'You do not have access to this',
    productUnavailable: 'A product in your order is not available any more',
    notEnoughStock: 'Not enough {name} in stock (left: {left})',
    shippingUnavailable: 'This shipping method is not available',
    shippingNotThere: 'This shipping method does not deliver to {country}',
    statusNotAllowed: 'An order cannot go from {from} to {to}',
    statusChanged: 'The order was changed by somebody else, please reload it',
    orderExpired: 'Payment time ran out',
    addressLimit: 'You can keep up to {max} addresses, please delete one first',
    noteNotYours: 'Only the author of a note (or an admin) may change or delete it',
    orderAddressRequired: 'Choose one of your saved addresses (addressId)',
    guestDetailsRequired: 'Without an account, send your email and the delivery address',
    emailTaken: 'This email already has an account. Log in with your password, or with a code sent to the email.',
    templateInUse: 'The shop sends this email: change it or switch it off, but it cannot be deleted',
    templateMustStayActive: 'Logging in with an email code needs this email: it cannot be switched off',
    templateUnknownPlaceholders: 'Unknown placeholders: {unknown}. This email can use: {allowed}',
    cancelledByCustomer: 'you cancelled it',
    cancelledByShop: 'the shop cancelled it',
    notPayable: 'Only an order that is waiting for payment can be paid',
    paymentBeingConfirmed: 'This order has just been paid; Stripe is confirming it, please wait a moment',
    webhookSignatureInvalid: 'This request is not signed by Stripe',
    paidByCard: 'Paid by card{card}',
    paidAfterCancel: 'Paid when the order no longer waited for payment (cancelled, or paid another way): refund it',
    refundNotPossible: 'Only a payment that went through can be refunded',
    refundTooLarge: 'At most {left} can still be refunded from this payment',
    refundRefused: 'Stripe refused the refund: {reason}',
    refundNote: 'Refunded {amount}{reason}',
    refundNoReason: 'not given',
    refundMadeInStripe: 'Made in the Stripe Dashboard',
    // The reason chosen for a refund in the Stripe Dashboard, as the customer reads it.
    refundReasonRequested: 'requested by you',
    refundReasonDuplicate: 'the payment was taken twice',
    refundReasonFraud: 'the payment was not made by the card holder',
    paymentsNotSetUp: 'Card payments are not set up on this server',
    paymentProviderFailed: 'The payment service did not answer, please try again',
    returnUrlNotAllowed: 'The return address must be on this shop\'s website ({allowed})',
    slugNeeded: 'The slug could not be made from the name, please send one (letters, digits, hyphens)',
    ownRole: 'You cannot change your own role',
    deletedUserName: 'Deleted user',
    ownAccount: 'You cannot delete your own account here',
    wrongCurrentPassword: 'The current password is wrong',
    messageCustomerRequired: 'Say which customer to write to (customer)',
    messageConversationRequired: 'Say which conversation to read (conversation)',
    // How a staff member signs a message in the email, and the line about the order it is about.
    messageSignature: '{name} from Copper Bean Coffee',
    messageAboutOrder: 'About order {number}.',
    reportPeriodWrong: 'The period must start no later than it ends, and be at most {max} days long',
  },
};

// The one settings document in the database.
class SettingRecord extends BaseModel {
  static schema = SettingCollection;
}
const KEY = 'main';

class Settings {
  static #instance;

  // Always the same object: every module that imports settings sees the same values.
  static getInstance() {
    this.#instance ??= new Settings();
    return this.#instance;
  }

  #overrides = {};

  constructor() {
    this.#apply();
  }

  // Reads the admin's changes from the database. server.js calls it once at startup;
  // until then (and in tests that do not call it) the defaults are used.
  async load() {
    const record = await SettingRecord.findOne({ key: KEY }, { required: false });
    this.#overrides = record?.values ?? {};
    this.#apply();
    return this;
  }

  // Saves changes (for the CRM settings page) and applies them right away.
  // Nested: update({ otp: { maxAttempts: 3 } }) leaves ttlMinutes as it was.
  async update(changes) {
    this.#overrides = merge(this.#overrides, changes);
    await SettingRecord.updateOne({ key: KEY }, { $set: { values: this.#overrides } }, { upsert: true });
    this.#apply();
    return this;
  }

  // Back to the defaults (also handy in tests).
  async reset() {
    this.#overrides = {};
    await SettingRecord.updateOne({ key: KEY }, { $set: { values: {} } }, { upsert: true });
    this.#apply();
    return this;
  }

  // An address on the website: settings.link('order', { orderId }) -> http://localhost:3000/order?id=...
  link(name, vars = {}) {
    const template = this.links[name];
    if (template === undefined) throw new Error(`No link "${name}" in settings`);
    return render(template, { appUrl: config.APP_URL, ...vars });
  }

  // A short message with its {placeholders} filled in: settings.message('otpCooldown', { seconds: 42 }).
  message(name, vars = {}) {
    const template = this.messages[name];
    if (template === undefined) throw new Error(`No message "${name}" in settings`);
    return render(template, vars);
  }

  // Current values = defaults with the admin's changes on top, as plain properties.
  // Only sections that exist in DEFAULTS are applied, so a stray key in the database
  // (say, "load") can never replace a method of this object.
  #apply() {
    const values = merge(DEFAULTS, this.#overrides);
    for (const section of Object.keys(DEFAULTS)) this[section] = values[section];
  }
}

// Deep merge of plain objects: `extra` wins, nested objects are merged, not replaced.
function merge(base, extra) {
  const result = { ...base };
  for (const [key, value] of Object.entries(extra ?? {})) {
    const both = isPlainObject(value) && isPlainObject(base?.[key]);
    result[key] = both ? merge(base[key], value) : value;
  }
  return result;
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const settings = Settings.getInstance();
