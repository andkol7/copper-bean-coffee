import { BaseModel } from '../../lib/BaseModel.js';
import { config } from '../../config.js';
import { badRequest, conflict, serviceUnavailable, unauthorized } from '../../lib/errors.js';
import { Order } from '../orders/model.js';
import { StripePaymentAccount } from '../payment-accounts/model.js';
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

    // The same customer pressing "Pay" twice gets the same page while it is still open.
    const open = await Payment.findOne(
      { order: order.id, type: 'payment', status: 'pending', expiresAt: { $gt: new Date(Date.now() + REUSE_MARGIN_MS) } },
      { required: false },
    );
    if (open) return open;

    // The customer's Stripe account (made on their first payment). 503 when payments are not set up.
    const customer = String(order.customer) === actor.id ? actor : await User.findById(order.customer);
    let account;
    try {
      account = await StripePaymentAccount.forCustomer(customer);
    } catch (err) {
      throw Payment.#providerError(err, order);
    }

    await Payment.#closeOpenPages(account, order); // an older page about to close must not take a second payment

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

  // Closes the order's payment pages that are still open, so only the newest can take money.
  static async #closeOpenPages(account, order) {
    const { items } = await Payment.list({ order: order.id, type: 'payment', status: 'pending' }, { limit: 50 });
    for (const old of items) {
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
