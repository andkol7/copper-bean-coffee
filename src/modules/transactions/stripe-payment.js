import { config } from '../../config.js';
import { badRequest, conflict, serviceUnavailable, unauthorized } from '../../lib/errors.js';
import { stripeGateway } from '../../lib/stripe.js';
import { events } from '../../lib/events.js';
import { Order } from '../orders/model.js';
import { StripePaymentAccount } from '../payment-accounts/stripe.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { Transaction } from './model.js';

// Stripe keeps a Checkout page open at least 30 minutes and at most 24 hours.
const MIN_OPEN_MS = 31 * 60_000; // a minute of margin over Stripe's 30
const MAX_OPEN_MS = 23 * 60 * 60_000;
// An open page with less than this left is not handed out again: a new one is made instead.
const REUSE_MARGIN_MS = 5 * 60_000;

// The reason picked for a refund in the Stripe Dashboard -> the message the customer reads.
const REFUND_REASON = { requested_by_customer: 'refundReasonRequested', duplicate: 'refundReasonDuplicate', fraudulent: 'refundReasonFraud' };

// What Stripe calls a refund's status, in our words (the rest: still pending).
const REFUND_STATUS = { succeeded: 'succeeded', failed: 'failed', canceled: 'failed' };

// Paying for an order by card through Stripe Checkout (a payment page hosted by Stripe), and giving
// it back. Everything this shop says to Stripe about money is in this file; the customer on
// Stripe's side and the saved cards are in payment-accounts/stripe.js.
//   POST /api/v1/payments { orderId }  ->  201 { details: { checkoutUrl }, expiresAt, amountCents, status: 'pending' }
// The browser then goes to the page. Whether the money arrived is NOT decided here: Stripe tells
// the server through its webhook (stripe-events), so a customer cannot fake "I paid".
// details: { checkoutSessionId, checkoutUrl, paymentIntentId, methodType, card }; a refund's: { refundId }.
export class StripePayment extends Transaction {
  static provider = 'stripe';
  static required = ['orderId'];

  // actor: the logged-in user; guestOrder: the order of a guest link (the controller checked its token).
  async create({ actor, guestOrder } = {}) {
    if (!actor && !guestOrder) throw unauthorized();
    const { orderId, successUrl, cancelUrl } = this;
    for (const field of ['orderId', 'successUrl', 'cancelUrl']) delete this[field];

    StripePayment.returnUrl(successUrl); // a return address off the site is refused before anything else
    StripePayment.returnUrl(cancelUrl);

    const order = guestOrder ?? (await Order.findFor(orderId, actor)); // somebody else's order is a 404
    if (order.status !== 'pending_payment') throw conflict(settings.message('notPayable'));

    // The customer's Stripe account (made on their first payment). Paying by a guest link has none:
    // nobody is logged in, so Stripe gets only the email, and no card can be saved. 503 when payments
    // are not set up.
    const customer = String(order.customer) === actor?.id ? actor : await User.findById(order.customer);
    let account = null;
    try {
      if (guestOrder) stripeGateway.get();
      else account = await StripePaymentAccount.forCustomer(customer);
    } catch (err) {
      throw StripePayment.#providerError(err, order);
    }

    // Earlier pages of this order that we still think are open. Stripe is asked about each one,
    // because the money may already be in while its webhook is still on the way: then a new page
    // would let the customer pay twice.
    const { items: pending } = await StripePayment.list({ order: order.id, type: 'payment', provider: 'stripe', status: 'pending' }, { limit: 50 });
    for (const earlier of pending) {
      const session = earlier.details?.checkoutSessionId ? await StripePayment.#checkoutSession(earlier.details.checkoutSessionId) : null;
      const state = session?.status ?? 'expired';
      if (state === 'complete') {
        await StripePayment.settleCheckout(session); // the webhook is late or lost: settle it now
        throw conflict(settings.message('paymentBeingConfirmed'));
      }
      // The same customer pressing "Pay" again gets the same page while it is still open long enough.
      if (state === 'open' && earlier.expiresAt > new Date(Date.now() + REUSE_MARGIN_MS)) return earlier;
    }
    // Anything else is closed (on Stripe too), so only the new page can take money.
    for (const old of pending) await old.#closePage();

    const now = Date.now();
    // Open at least as long as Stripe requires, and until the order's own deadline if that is later.
    const expiresAt = new Date(Math.min(now + MAX_OPEN_MS, Math.max(now + MIN_OPEN_MS, order.payBy?.getTime() ?? 0)));

    Object.assign(this, {
      order: order.id,
      customer: order.customer,
      paymentAccount: account?.id,
      provider: StripePayment.provider,
      type: 'payment',
      status: 'pending',
      amountCents: order.totalCents,
      currency: order.currency,
      expiresAt,
      createdBy: actor?.id,
    });
    await super.create(); // first, so the payment page can carry this transaction's id

    let page;
    try {
      if (account) await account.prefill(order.shippingAddress);
      page = await this.#openPage({
        order,
        account,
        email: customer.email,
        successUrl: StripePayment.returnUrl(successUrl) ?? settings.link('paymentSuccess', { orderId: order.id }),
        cancelUrl: StripePayment.returnUrl(cancelUrl) ?? settings.link('paymentCancelled', { orderId: order.id }),
      });
    } catch (err) {
      await this.update({ status: 'failed', note: String(err.message).slice(0, 500) });
      throw StripePayment.#providerError(err, order);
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

  // ---------- Payments: what Stripe reports (webhook, or the reconcile job) ----------

  // A payment page was paid. Marks the transaction succeeded with a copy of the card, saves the
  // card to the customer's account if they chose to, checks the amount, and marks the order paid.
  // Returns what it came to. Runs safely any number of times: only the first one changes anything.
  static async settleCheckout(session) {
    const payment = await StripePayment.findOne({ 'details.checkoutSessionId': session.id }, { required: false });
    if (!payment) return 'unknown'; // a page we did not make (e.g. `stripe trigger`): nothing to do
    if (session.payment_status !== 'paid') return 'not-paid-yet'; // a slower method: wait for async_payment_succeeded

    const account = payment.paymentAccount ? await StripePaymentAccount.findById(payment.paymentAccount) : null; // none: a guest
    const details = await StripePayment.#paidWith(session.payment_intent, account);
    const amountRight = session.amount_total === payment.amountCents && session.currency === payment.currency;

    // pending -> succeeded, once. "expired" too: we may have closed a page that was being paid.
    const first = await payment.updateIf(
      { status: { $in: ['pending', 'expired'] } },
      {
        $set: {
          status: 'succeeded',
          settledAt: new Date(),
          'details.paymentIntentId': details.paymentIntentId,
          'details.methodType': details.methodType,
          'details.card': details.card,
          ...(amountRight ? {} : { note: `Stripe charged ${session.amount_total} ${session.currency}, the order is ${payment.amountCents} ${payment.currency}` }),
        },
      },
    );
    if (!first) return 'already';
    await events.emit('payment.succeeded', { payment }); // the money is in, whatever happens to the order below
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
      // The order no longer waits for payment (it expired, was cancelled, or an admin marked it paid
      // by hand): the money is in but there is nothing to ship. Recorded for an admin to refund.
      await payment.update({ note: settings.message('paidAfterCancel') });
      console.error(`Order ${order.number} was paid by card while it was ${order.status}: refund payment ${payment.id}`);
      return 'paid-after-cancel';
    }
    return 'paid';
  }

  // A payment page closed without money (expired), or a slower method failed.
  static async closeCheckout(session, status) {
    const payment = await StripePayment.findOne({ 'details.checkoutSessionId': session.id }, { required: false });
    if (!payment) return 'unknown';
    return (await payment.updateIf({ status: 'pending' }, { $set: { status } })) ? status : 'already';
  }

  // ---------- Refunds ----------

  // Gives money back to the card, all or part. Stripe answers with the refund and its status
  // ('succeeded' for most cards at once, else 'pending' and a webhook later). The idempotency key
  // makes a retry return the same refund instead of a second one; the metadata lets the webhook
  // find our refund even before we have saved Stripe's refund id.
  async sendRefund(refund) {
    let result;
    try {
      result = await stripeGateway.get().refunds.create(
        { payment_intent: this.details.paymentIntentId, amount: refund.amountCents, metadata: { transactionId: refund.id, orderId: String(refund.order) } },
        { idempotencyKey: `refund-${refund.id}` },
      );
    } catch (err) {
      // Stripe saying no (already refunded, a disputed charge...) is worth showing to the admin.
      if (err.type === 'StripeInvalidRequestError') throw Object.assign(conflict(settings.message('refundRefused', { reason: err.message })), { cause: err });
      if (err.status === 503) throw err; // ours: payments are not set up
      console.error(`Stripe refund failed for payment ${this.id}: ${err.message}`);
      throw Object.assign(serviceUnavailable(settings.message('paymentProviderFailed')), { cause: err });
    }
    return { status: REFUND_STATUS[result.status] ?? 'pending', details: { refundId: result.id } };
  }

  // charge.refund.updated, or one refund from the list in syncCharge: brings our record in line
  // with Stripe. A refund we do not know was made outside the shop (the Stripe Dashboard): it is
  // recorded too, so the shop and Stripe agree about the money.
  static async syncRefund(stripeRefund) {
    const payment = await StripePayment.findOne({ type: 'payment', 'details.paymentIntentId': stripeRefund.payment_intent }, { required: false });
    if (!payment) return 'unknown';
    const refund = (await StripePayment.#findRefund(stripeRefund)) ?? (await payment.#recordOutsideRefund(stripeRefund));
    if (!refund.details?.refundId) await refund.updateIf({}, { $set: { 'details.refundId': stripeRefund.id } });
    return payment.finishRefund(refund, REFUND_STATUS[stripeRefund.status] ?? 'pending', { failure: stripeRefund.failure_reason ?? undefined });
  }

  // charge.refunded: Stripe names the payment, not the refund, so its refunds are read and synced.
  static async syncCharge(charge) {
    const payment = await StripePayment.findOne({ type: 'payment', 'details.paymentIntentId': charge.payment_intent }, { required: false });
    if (!payment) return 'unknown';
    const { data: stripeRefunds } = await stripeGateway.get().refunds.list({ payment_intent: charge.payment_intent, limit: 100 });
    const outcomes = [];
    for (const stripeRefund of stripeRefunds) outcomes.push(await StripePayment.syncRefund(stripeRefund));
    return outcomes.includes('refunded') ? 'refunded' : (outcomes[0] ?? 'already');
  }

  // ---------- The job reconcile-payments ----------

  // Asks Stripe about payments and refunds still pending here (older than a minute), in case a
  // webhook was lost or came while the server was down. Returns how many it settled or closed.
  static async reconcile() {
    const minuteAgo = new Date(Date.now() - 60_000);
    const oldest = { limit: 50, sort: { createdAt: 1, _id: 1 } };
    let changed = 0;

    const { items: payments } = await StripePayment.list(
      { type: 'payment', provider: 'stripe', status: 'pending', 'details.checkoutSessionId': { $type: 'string' }, createdAt: { $lt: minuteAgo } },
      oldest,
    );
    for (const payment of payments) {
      const session = await StripePayment.#checkoutSession(payment.details.checkoutSessionId);
      if (session.status === 'complete' && ['paid', 'paid-after-cancel', 'amount-mismatch'].includes(await StripePayment.settleCheckout(session))) changed++;
      if (session.status === 'expired' && (await StripePayment.closeCheckout(session, 'expired')) === 'expired') changed++;
    }

    const { items: refunds } = await Transaction.list(
      { type: 'refund', provider: 'stripe', status: 'pending', 'details.refundId': { $type: 'string' }, createdAt: { $lt: minuteAgo } },
      oldest,
    );
    for (const refund of refunds) {
      const stripeRefund = await stripeGateway.get().refunds.retrieve(refund.details.refundId);
      if (['refunded', 'refund-failed'].includes(await StripePayment.syncRefund(stripeRefund))) changed++;
    }
    return changed;
  }

  // ---------- Talking to Stripe ----------

  // Opens a Stripe Checkout page for the order. Stripe shows the customer's saved cards there and
  // offers to save a new one, so the card form is always Stripe's and never ours.
  async #openPage({ order, account, email, successUrl, cancelUrl }) {
    const ids = { orderId: order.id, transactionId: this.id, orderNumber: order.number };
    return stripeGateway.get().checkout.sessions.create(
      {
        mode: 'payment',
        line_items: StripePayment.#lineItems(order),
        client_reference_id: order.id,
        // Both point back to us: Stripe sends them with its events, and with the payment itself.
        metadata: ids,
        payment_intent_data: { metadata: ids },
        // A customer: their Stripe customer, with their saved cards and the offer to save this one.
        // A guest: only the email; Stripe keeps no customer for it.
        ...(account
          ? { customer: account.stripeCustomerId, saved_payment_method_options: { payment_method_save: 'enabled' } }
          : { customer_email: email }),
        // Always in the order's currency (US dollars): no "pay in your own currency" offer, so the
        // amount Stripe reports and any refund are exactly the order's.
        adaptive_pricing: { enabled: false },
        success_url: successUrl,
        cancel_url: cancelUrl,
        expires_at: Math.floor(this.expiresAt.getTime() / 1000),
      },
      // Pressing twice, or a retry after a network error, never makes two pages for one attempt.
      { idempotencyKey: `checkout-${this.id}` },
    );
  }

  // Closes this payment's page if it is still open, so it can no longer take money. A page that is
  // closed or paid already is fine: Stripe says so, and the webhook settles a payment.
  async #closePage() {
    if (this.details?.checkoutSessionId) await stripeGateway.get().checkout.sessions.expire(this.details.checkoutSessionId).catch(() => {});
    await this.updateIf({ status: 'pending' }, { $set: { status: 'expired' } });
  }

  // The whole payment page as Stripe has it now: status 'open', 'complete' (paid) or 'expired'.
  static async #checkoutSession(sessionId) {
    return stripeGateway.get().checkout.sessions.retrieve(sessionId);
  }

  // What a payment was made with: the card's brand and last 4 digits, and whether the customer
  // chose to save it (then Stripe attached it to the customer of this account).
  static async #paidWith(paymentIntentId, account) {
    const intent = await stripeGateway.get().paymentIntents.retrieve(paymentIntentId, { expand: ['payment_method'] });
    const method = intent.payment_method;
    const card = method?.card
      ? { brand: method.card.brand, last4: method.card.last4, expMonth: method.card.exp_month, expYear: method.card.exp_year, wallet: method.card.wallet?.type ?? null }
      : null;
    return {
      paymentIntentId: intent.id,
      paymentMethodId: method?.id ?? null,
      methodType: method?.type ?? null, // card, link...
      card,
      saved: Boolean(account && method?.customer) && method.customer === account.stripeCustomerId,
    };
  }

  // What the Stripe page lists: every item at the price in the order (not today's price), plus
  // delivery. Their sum is exactly the order's total, so the customer pays what the order says.
  static #lineItems(order) {
    const line = (name, unitAmount, quantity) => ({
      quantity,
      price_data: { currency: order.currency, unit_amount: unitAmount, product_data: { name } },
    });
    const items = order.items.map((item) => line(item.name, item.unitPriceCents, item.quantity));
    if (order.shipping.priceCents > 0) items.push(line(`Delivery: ${order.shipping.name}`, order.shipping.priceCents, 1));
    return items;
  }

  // Our refund for a Stripe refund: by the transaction id we gave Stripe, or by Stripe's refund id.
  static async #findRefund(stripeRefund) {
    const id = stripeRefund.metadata?.transactionId;
    const byOurId = /^[0-9a-f]{24}$/i.test(id ?? '') ? await Transaction.findOne({ _id: id, type: 'refund' }, { required: false }) : null;
    return byOurId ?? Transaction.findOne({ type: 'refund', 'details.refundId': stripeRefund.id }, { required: false });
  }

  // A refund made in the Stripe Dashboard: the money is already back with the customer.
  async #recordOutsideRefund(stripeRefund) {
    try {
      return await this.startRefund({
        amountCents: stripeRefund.amount,
        reason: REFUND_REASON[stripeRefund.reason] && settings.message(REFUND_REASON[stripeRefund.reason]), // none: "not given"
        note: settings.message('refundMadeInStripe'), // for staff
        details: { refundId: stripeRefund.id },
        outside: true,
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      // The same refund recorded by a parallel event a moment ago (startRefund gave the money back): use that one.
      return Transaction.findOne({ type: 'refund', 'details.refundId': stripeRefund.id });
    }
  }

  // Our own 503s pass through; anything from Stripe becomes "the payment service did not answer".
  static #providerError(err, order) {
    if (err.status === 503) return err;
    console.error(`Stripe failed for order ${order.number}: ${err.message}`);
    return serviceUnavailable(settings.message('paymentProviderFailed'));
  }
}

Transaction.register(StripePayment);
