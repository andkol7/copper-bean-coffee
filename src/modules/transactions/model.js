import { BaseModel } from '../../lib/BaseModel.js';
import { config } from '../../config.js';
import { badRequest, conflict, serviceUnavailable, unauthorized } from '../../lib/errors.js';
import { Order } from '../orders/model.js';
import { PaymentAccount, StripePaymentAccount } from '../payment-accounts/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { TransactionCollection } from './schema.js';

// Stripe keeps a Checkout page open at least 30 minutes and at most 24 hours.
const MIN_OPEN_MS = 31 * 60_000; // a minute of margin over Stripe's 30
const MAX_OPEN_MS = 23 * 60 * 60_000;
// An open page with less than this left is not handed out again: a new one is made instead.
const REUSE_MARGIN_MS = 5 * 60_000;

// One movement of money for an order. See schema.js for the fields.
export class Transaction extends BaseModel {
  static schema = TransactionCollection;

  // GET /api/v1/transactions?order=id&type=payment. Customers see only their own orders' money.
  static listFilter({ order, type, status } = {}, { actor } = {}) {
    const filter = {};
    if (!actor.isStaff) filter.customer = actor.id;
    if (order) filter.order = order;
    if (type) filter.type = type;
    if (status) filter.status = status;
    return filter;
  }
}

// Paying for an order by card through Stripe Checkout (a payment page hosted by Stripe).
//   POST /api/v1/payments { orderId }  ->  201 { details: { checkoutUrl }, expiresAt, amountCents, status: 'pending' }
// The browser then goes to the page. Whether the money arrived is NOT decided here: Stripe tells
// the server through a webhook (the next step), so a customer cannot fake "I paid".
// Everything Stripe-specific is in StripePaymentAccount; this class only keeps the record.
export class Payment extends Transaction {
  static required = ['orderId'];

  async create({ actor } = {}) {
    if (!actor) throw unauthorized();
    const { orderId, successUrl, cancelUrl } = this;
    for (const field of ['orderId', 'successUrl', 'cancelUrl']) delete this[field];

    Payment.returnUrl(successUrl); // a return address off the site is refused before anything else
    Payment.returnUrl(cancelUrl);

    const order = await Order.findFor(orderId, actor); // somebody else's order is a 404
    if (order.status !== 'pending_payment') throw conflict(settings.message('notPayable'));

    // The customer's Stripe account (made on their first payment). 503 when payments are not set up.
    const customer = String(order.customer) === actor.id ? actor : await User.findById(order.customer);
    let account;
    try {
      account = await StripePaymentAccount.forCustomer(customer);
    } catch (err) {
      throw Payment.#providerError(err, order);
    }

    // Earlier pages of this order that we still think are open. Stripe is asked about each one,
    // because the money may already be in while its webhook is still on the way: then a new page
    // would let the customer pay twice.
    const { items: pending } = await Payment.list({ order: order.id, type: 'payment', status: 'pending' }, { limit: 50 });
    for (const earlier of pending) {
      const session = earlier.details?.checkoutSessionId ? await account.checkoutSession(earlier.details.checkoutSessionId) : null;
      const state = session?.status ?? 'expired';
      if (state === 'complete') {
        await Payment.settleCheckout(session); // the webhook is late or lost: settle it now
        throw conflict(settings.message('paymentBeingConfirmed'));
      }
      // The same customer pressing "Pay" again gets the same page while it is still open long enough.
      if (state === 'open' && earlier.expiresAt > new Date(Date.now() + REUSE_MARGIN_MS)) return earlier;
    }
    // Anything else is closed (on Stripe too), so only the new page can take money.
    await Payment.#closeOpenPages(account, pending);

    const now = Date.now();
    // Open at least as long as Stripe requires, and until the order's own deadline if that is later.
    const expiresAt = new Date(Math.min(now + MAX_OPEN_MS, Math.max(now + MIN_OPEN_MS, order.payBy?.getTime() ?? 0)));

    Object.assign(this, {
      order: order.id,
      customer: order.customer,
      paymentAccount: account.id,
      type: 'payment',
      status: 'pending',
      amountCents: order.totalCents,
      currency: order.currency,
      expiresAt,
      createdBy: actor.id,
    });
    await super.create(); // first, so the payment page can carry this transaction's id

    let page;
    try {
      page = await account.startCheckout({
        order,
        transaction: this,
        expiresAt,
        successUrl: Payment.returnUrl(successUrl) ?? settings.link('paymentSuccess', { orderId: order.id }),
        cancelUrl: Payment.returnUrl(cancelUrl) ?? settings.link('paymentCancelled', { orderId: order.id }),
      });
    } catch (err) {
      await this.update({ status: 'failed', note: String(err.message).slice(0, 500) });
      throw Payment.#providerError(err, order);
    }

    await this.update({ details: { checkoutSessionId: page.id, checkoutUrl: page.url } });
    await order.keepUnpaidUntil(expiresAt); // the order waits as long as its payment page is open
    return this;
  }

  // Where Stripe sends the customer back is the client's choice (a website page, an app's page), but
  // only on the shop's own website: otherwise a payment could end on a look-alike phishing page
  // (an "open redirect"). The check happens before any money moves.
  static returnUrl(url) {
    if (url === undefined) return undefined;
    if (new URL(url).origin !== new URL(config.APP_URL).origin) {
      throw badRequest(settings.message('returnUrlNotAllowed', { allowed: new URL(config.APP_URL).origin }));
    }
    return url;
  }

  // ---------- What Stripe reports (webhook, or the reconcile job) ----------

  // A payment page was paid. Marks the transaction succeeded with a copy of the card, saves the
  // card to the customer's account if they chose to, checks the amount, and marks the order paid.
  // Returns what it came to. Runs safely any number of times: only the first one changes anything.
  static async settleCheckout(session) {
    const payment = await Payment.findOne({ 'details.checkoutSessionId': session.id }, { required: false });
    if (!payment) return 'unknown'; // a page we did not make (e.g. `stripe trigger`): nothing to do
    if (session.payment_status !== 'paid') return 'not-paid-yet'; // a slower method: wait for async_payment_succeeded

    const account = await PaymentAccount.findById(payment.paymentAccount);
    const details = await account.paymentDetails(session.payment_intent);
    const amountRight = session.amount_total === payment.amountCents && session.currency === payment.currency;

    // pending -> succeeded, once. "expired" too: we may have closed a page that was being paid.
    const first = await payment.updateIf(
      { status: { $in: ['pending', 'expired'] } },
      {
        $set: {
          status: 'succeeded',
          'details.paymentIntentId': details.paymentIntentId,
          'details.methodType': details.methodType,
          'details.card': details.card,
          ...(amountRight ? {} : { note: `Stripe charged ${session.amount_total} ${session.currency}, the order is ${payment.amountCents} ${payment.currency}` }),
        },
      },
    );
    if (!first) return 'already';
    if (details.saved) await account.rememberCard(details);

    if (!amountRight) {
      console.error(`Payment ${payment.id}: ${payment.note ?? 'amount does not match the order'}; the order is left for staff`);
      return 'amount-mismatch';
    }

    const order = await Order.findById(payment.order);
    const card = details.card ? ` (${details.card.brand} •••• ${details.card.last4})` : '';
    try {
      await order.confirmPayment({ note: settings.message('paidByCard', { card }) });
    } catch (err) {
      if (err.status !== 409) throw err;
      // The order no longer waits for payment (it expired, was cancelled, or an admin marked it paid by hand): the money
      // is in but there is nothing to ship. Recorded for an admin to refund.
      await payment.update({ note: settings.message('paidAfterCancel') });
      console.error(`Order ${order.number} was paid by card while it was ${order.status}: refund payment ${payment.id}`);
      return 'paid-after-cancel';
    }
    return 'paid';
  }

  // A payment page closed without money (expired), or a slower method failed.
  static async closeCheckout(session, status) {
    const payment = await Payment.findOne({ 'details.checkoutSessionId': session.id }, { required: false });
    if (!payment) return 'unknown';
    return (await payment.updateIf({ status: 'pending' }, { $set: { status } })) ? status : 'already';
  }

  // The job reconcile-payments: asks Stripe about payments still pending here, in case a webhook
  // was lost or came while the server was down. Returns how many it settled or closed.
  static async reconcile() {
    const { items } = await Payment.list(
      { type: 'payment', status: 'pending', 'details.checkoutSessionId': { $type: 'string' }, createdAt: { $lt: new Date(Date.now() - 60_000) } },
      { limit: 50, sort: { createdAt: 1, _id: 1 } },
    );
    let changed = 0;
    for (const payment of items) {
      const account = await PaymentAccount.findById(payment.paymentAccount);
      const session = await account.checkoutSession(payment.details.checkoutSessionId);
      if (session.status === 'complete' && ['paid', 'paid-after-cancel', 'amount-mismatch'].includes(await Payment.settleCheckout(session))) changed++;
      if (session.status === 'expired' && (await Payment.closeCheckout(session, 'expired')) === 'expired') changed++;
    }
    return changed;
  }

  // Closes the order's payment pages that are still open, so only the newest can take money.
  static async #closeOpenPages(account, pending) {
    for (const old of pending) {
      if (old.details?.checkoutSessionId) await account.closeCheckout(old.details.checkoutSessionId);
      await old.updateIf({ status: 'pending' }, { $set: { status: 'expired' } });
    }
  }

  // Our own 503s pass through; anything from Stripe becomes "the payment service did not answer".
  static #providerError(err, order) {
    if (err.status === 503) return err;
    console.error(`Stripe failed for order ${order.number}: ${err.message}`);
    return serviceUnavailable(settings.message('paymentProviderFailed'));
  }
}
