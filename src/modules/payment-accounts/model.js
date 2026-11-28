import { BaseModel } from '../../lib/BaseModel.js';
import { stripeGateway } from '../../lib/stripe.js';
import { PaymentAccountCollection } from './schema.js';

// A customer's account with one way of paying (see schema.js). Each type is a class of its own
// with the same methods, so a Transaction never needs to know which provider it is talking to:
//   const account = await StripePaymentAccount.forCustomer(user);
//   const page = await account.startCheckout({ order, transaction });
// A new provider later (NMI, say) is one more subclass here; orders and transactions stay as they are.
export class PaymentAccount extends BaseModel {
  static schema = PaymentAccountCollection;
  static required = ['customer', 'type'];

  // Whatever is read from the database comes back as the class of its type.
  static fromDoc(doc) {
    if (!doc) return null;
    const Type = ACCOUNT_TYPES[doc.type] ?? PaymentAccount;
    return Type === this ? super.fromDoc(doc) : Type.fromDoc(doc);
  }

  // The customer's account of this class's type, created on first use. Atomic (upsert), so two
  // requests at the same moment end up with one account.
  static async forCustomer(user, initialData = {}) {
    return this.updateOne(
      { customer: user.id, type: this.type },
      { $setOnInsert: { customer: user.id, type: this.type, data: initialData } },
      { upsert: true },
    );
  }
}

// Cards through Stripe. data: { stripeCustomerId, cards: [...] }.
export class StripePaymentAccount extends PaymentAccount {
  static type = 'stripe';

  // The account, with a Customer on Stripe's side behind it (made once, on the first payment).
  static async forCustomer(user) {
    const existing = await this.findOne({ customer: user.id, type: 'stripe' }, { required: false });
    if (existing?.data.stripeCustomerId) return existing;

    // The idempotency key makes a second, parallel call get the SAME Stripe customer back,
    // instead of a duplicate one on Stripe's side.
    const customer = await stripeGateway.get().customers.create(
      { email: user.email, name: user.name, metadata: { userId: user.id } },
      { idempotencyKey: `customer-${user.id}` },
    );
    const account = await super.forCustomer(user, { stripeCustomerId: customer.id, cards: [] });
    if (!account.data.stripeCustomerId) await account.update({ data: { ...account.data, stripeCustomerId: customer.id, cards: account.data.cards ?? [] } });
    return account;
  }

  // Opens a Stripe Checkout page for the order. Returns { id, url, expiresAt } of the page.
  // Stripe shows the customer's saved cards there and offers to save a new one, so the card form
  // is always Stripe's and never ours.
  async startCheckout({ order, transaction, expiresAt, successUrl, cancelUrl }) {
    const ids = { orderId: order.id, transactionId: transaction.id, orderNumber: order.number };

    // Stripe fills its page from its customer: name, phone and billing address. They start as the
    // order's delivery address (the customer can change them there, if the card's address differs).
    const a = order.shippingAddress;
    await stripeGateway.get().customers.update(this.data.stripeCustomerId, {
      name: a.name,
      phone: a.phone,
      address: { line1: a.line1, line2: a.line2 ?? '', city: a.city, postal_code: a.postalCode, country: a.country },
    });

    const session = await stripeGateway.get().checkout.sessions.create(
      {
        mode: 'payment',
        customer: this.data.stripeCustomerId,
        line_items: StripePaymentAccount.lineItems(order),
        client_reference_id: order.id,
        // Both point back to us: Stripe sends them with its events, and with the payment itself.
        metadata: ids,
        payment_intent_data: { metadata: ids },
        saved_payment_method_options: { payment_method_save: 'enabled' },
        // Always in the order's currency (US dollars): no "pay in your own currency" offer, so the
        // amount Stripe reports and any refund are exactly the order's.
        adaptive_pricing: { enabled: false },
        success_url: successUrl,
        cancel_url: cancelUrl,
        expires_at: Math.floor(expiresAt.getTime() / 1000),
      },
      // Pressing twice, or a retry after a network error, never makes two pages for one attempt.
      { idempotencyKey: `checkout-${transaction.id}` },
    );
    return { id: session.id, url: session.url, expiresAt };
  }

  // What Stripe says about a payment page: 'open', 'complete' (the customer paid) or 'expired'.
  async checkoutState(sessionId) {
    return (await this.checkoutSession(sessionId)).status;
  }

  // The whole payment page as Stripe has it now.
  async checkoutSession(sessionId) {
    return stripeGateway.get().checkout.sessions.retrieve(sessionId);
  }

  // What a payment was made with: the card's brand and last 4 digits, and whether the customer
  // chose to save it (then Stripe attached it to our Stripe customer).
  async paymentDetails(paymentIntentId) {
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
      saved: Boolean(method?.customer) && method.customer === this.data.stripeCustomerId,
    };
  }

  // Adds a saved card to the account, once (atomic: two payments at once cannot add it twice).
  async rememberCard({ paymentMethodId, card }) {
    if (!paymentMethodId || !card) return;
    await StripePaymentAccount.updateOne(
      { _id: this.id, 'data.cards.id': { $ne: paymentMethodId } },
      { $push: { 'data.cards': { id: paymentMethodId, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } } },
      { required: false },
    );
  }

  // Closes a payment page that is still open, so it can no longer take money. A page that is
  // closed or paid already is fine: Stripe says so, and the webhook settles a payment.
  async closeCheckout(sessionId) {
    await stripeGateway.get().checkout.sessions.expire(sessionId).catch(() => {});
  }

  // What the Stripe page lists: every item at the price in the order (not today's price), plus
  // delivery. Their sum is exactly the order's total, so the customer pays what the order says.
  static lineItems(order) {
    const line = (name, unitAmount, quantity) => ({
      quantity,
      price_data: { currency: order.currency, unit_amount: unitAmount, product_data: { name } },
    });
    const items = order.items.map((item) => line(item.name, item.unitPriceCents, item.quantity));
    if (order.shipping.priceCents > 0) items.push(line(`Delivery: ${order.shipping.name}`, order.shipping.priceCents, 1));
    return items;
  }
}

// Money an admin records by hand (a bank transfer, cash on delivery). data: {}.
export class ManualPaymentAccount extends PaymentAccount {
  static type = 'manual';
}

const ACCOUNT_TYPES = { stripe: StripePaymentAccount, manual: ManualPaymentAccount };
