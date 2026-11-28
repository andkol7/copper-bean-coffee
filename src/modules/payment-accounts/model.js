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
        success_url: successUrl,
        cancel_url: cancelUrl,
        expires_at: Math.floor(expiresAt.getTime() / 1000),
      },
      // Pressing twice, or a retry after a network error, never makes two pages for one attempt.
      { idempotencyKey: `checkout-${transaction.id}` },
    );
    return { id: session.id, url: session.url, expiresAt };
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
