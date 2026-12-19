import * as otp from '../otp/settings.js';
import * as sessions from '../sessions/settings.js';
import * as orders from '../orders/settings.js';
import * as customers from '../customers/settings.js';
import * as requestLogs from '../request-logs/settings.js';
import * as transactions from '../transactions/settings.js';
import * as hourlyStats from '../hourly-stats/settings.js';
import * as telegram from '../telegram/settings.js';
import * as addresses from '../addresses/settings.js';

// The shop settings as they are until an admin changes them (see model.js). An admin may change any
// value from the settings page; the database keeps only the changes. A text may use only the
// {placeholders} its default uses, so the code always knows how to fill it in.
//
// Each module keeps its own sections in its settings.js (the bot's texts in telegram/settings.js...),
// next to the code that uses them; this file collects them. The sections used everywhere are here.
const SHARED = {
  // Requests per IP address, for routes with a `rateLimit` field in routes.js.
  // `max` applies at once after a change; `windowMinutes` on the next restart.
  rateLimits: {
    login: { windowMinutes: 15, max: 10 },
    otp: { windowMinutes: 60, max: 5 },
    register: { windowMinutes: 60, max: 10 },
    order: { windowMinutes: 60, max: 20 },
    message: { windowMinutes: 10, max: 30 },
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
    // The shop's front page (the bot's "Open the shop" button).
    shop: '{appUrl}/',
  },
  messages: {
    // The same answer whether the email is registered or not, so it cannot be used
    // to find out who has an account.
    otpCodeSent: 'If this email is registered, a login code has been sent to it.',
    otpCodeSentTelegram: 'If this email is registered and linked to Telegram, a login code has been sent to the Telegram chat.',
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
    templateMustStayActive: 'The shop needs this email to send login or Telegram codes: it cannot be switched off',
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
    telegramNotSetUp: 'Telegram is not set up on this server',
    telegramSecretInvalid: 'This request does not come from Telegram',
    telegramNotLinked: 'Your account is not linked to a Telegram chat',
    settingUnknownPlaceholders: '{setting}: unknown placeholders {unknown}. It can use: {allowed}',
    settingLinkOutside: "{setting} must start with {appUrl}: links lead to this shop's website",
  },
};

const SHARED_ABOUT = {
  rateLimits: 'Requests per IP address in a window of minutes. A new max applies at once, a new window after a restart.',
  links: 'Pages of the website used in emails and after payment. {appUrl} is the site address from the server settings.',
  messages: 'Short texts the shop shows or sends: errors, notices, notes. Words in {braces} are filled in by the shop.',
};

const MODULES = [otp, sessions, orders, customers, requestLogs, transactions, hourlyStats, telegram, addresses];

// The order of the sections on the settings page.
const ORDER = ['otp', 'rateLimits', 'passwordLock', 'orders', 'customers', 'requestLogs', 'links', 'payments', 'reports', 'telegram', 'bot', 'addresses', 'messages'];

function collect(pick) {
  const all = Object.assign({}, pick({ SETTINGS: SHARED, ABOUT: SHARED_ABOUT }), ...MODULES.map(pick));
  const missing = ORDER.filter((key) => !(key in all));
  const unplaced = Object.keys(all).filter((key) => !ORDER.includes(key));
  if (missing.length || unplaced.length) throw new Error(`Settings sections out of place: missing ${missing}, not in ORDER ${unplaced}`);
  return Object.fromEntries(ORDER.map((key) => [key, all[key]]));
}

export const DEFAULTS = collect((module) => module.SETTINGS);
export const ABOUT = collect((module) => module.ABOUT);
