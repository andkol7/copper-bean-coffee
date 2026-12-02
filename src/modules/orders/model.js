import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../../config.js';
import { OrderCollection } from './schema.js';
import { BaseModel } from '../../lib/BaseModel.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { formatMoney } from '../../lib/template.js';
import { Address } from '../addresses/model.js';
import { Counter } from '../counters/model.js';
import { EmailTemplate } from '../email-templates/model.js';
import { Product } from '../products/model.js';
import { settings } from '../settings/model.js';
import { ShippingMethod } from '../shipping/model.js';
import { normalizeEmail, User } from '../users/model.js';

// The state machine: from which status to which, and which roles may do it.
//   pending_payment -> paid       Stripe (the webhook), or an admin by hand (recorded as a manual payment)
//   pending_payment -> cancelled  the customer (their own order), a manager, an admin
//   paid -> shipped -> completed  a manager or an admin
//   paid | shipped | completed -> refunded   only through a refund of all the money (no roles: nobody
//                                            can just set it, the status follows the money)
// Anything not listed is refused, e.g. cancelling a paid order (that is a refund).
const TRANSITIONS = {
  pending_payment: { paid: ['admin'], cancelled: ['customer', 'manager', 'admin'] },
  paid: { shipped: ['manager', 'admin'], refunded: [] },
  shipped: { completed: ['manager', 'admin'], refunded: [] },
  completed: { refunded: [] },
};

// An order. Customers place and cancel their own; staff see all and move them along. A guest
// (no account) orders with an email and a typed address, and opens the order with a guest link.
//   POST  /api/v1/orders       { items: [{ product, quantity }], addressId, shippingMethodId, note? }
//                              guest: { items, email, address: { name, phone, line1, ... }, shippingMethodId }
//   PATCH /api/v1/orders/:id   { status, note? }
// The client never sends a price or a total: they are worked out here from the database.
export class Order extends BaseModel {
  static schema = OrderCollection;
  static required = ['items', 'shippingMethodId'];

  // ---------- Placing an order ----------

  // actor: the logged-in customer, or nobody for a guest. A guest's answer carries guestToken once,
  // for the page to open the order (the same link goes out in the emails).
  async create({ actor } = {}) {
    // What the client sent. None of it is stored as it is: the stored items, shipping and address
    // are copies made below.
    const { items: wanted, addressId, shippingMethodId, email, address: typed } = this;
    for (const field of ['items', 'addressId', 'shippingMethodId', 'email', 'address']) delete this[field];

    // Where it goes: one of the customer's saved addresses, or the one a guest typed.
    let address;
    if (actor) {
      if (!addressId) throw badRequest(settings.message('orderAddressRequired'));
      address = await Address.findOwn(addressId, actor); // 404 for somebody else's address
    } else {
      if (addressId) throw unauthorized(settings.message('authRequired')); // a saved address needs its owner
      if (!email || !typed) throw badRequest(settings.message('guestDetailsRequired'));
      address = typed;
      this.guest = { email: normalizeEmail(email), name: typed.name };
    }
    const method = await ShippingMethod.findOne({ _id: shippingMethodId, active: true }, { required: false });
    if (!method) throw badRequest(settings.message('shippingUnavailable'));
    if (!method.servesCountry(address.country)) {
      throw badRequest(settings.message('shippingNotThere', { country: address.country }));
    }

    // Stock is taken first. If anything goes wrong from here on, it is put back.
    const lines = await Order.#reserveStock(wanted);
    try {
      const { numberPrefix, numberStart } = settings.orders;
      const subtotalCents = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
      const shippingCents = method.costFor(subtotalCents);

      this.customer = actor?.id;
      this.items = lines;
      this.subtotalCents = subtotalCents;
      this.shipping = { method: method.id, name: method.name, priceCents: shippingCents };
      this.shippingAddress = {
        name: address.name,
        phone: address.phone,
        line1: address.line1,
        line2: address.line2,
        city: address.city,
        postalCode: address.postalCode,
        country: address.country,
      };
      this.totalCents = subtotalCents + shippingCents;
      this.status = 'pending_payment';
      this.statusHistory = [{ status: 'pending_payment', at: new Date(), by: actor?.id }];
      this.payBy = new Date(Date.now() + settings.orders.unpaidExpireMinutes * 60_000);

      // The number comes last, once the order is certain to go through, so a refused order
      // does not use one up (a number can still be lost if saving fails right after this).
      this.number = `${numberPrefix}${numberStart - 1 + (await Counter.next('order'))}`;

      await super.create();
    } catch (err) {
      await Order.#releaseStock(lines);
      throw err;
    }
    await this.#notify('order.created', { payWithinMinutes: settings.orders.unpaidExpireMinutes });
    return actor ? this : { ...this.toJSON(), guestToken: Order.guestToken(this.id) };
  }

  // Takes the stock of every item, or none of it. Returns the order lines.
  static async #reserveStock(wanted) {
    const lines = [];
    try {
      for (const { product, quantity } of wanted) {
        // One atomic step: take the stock only if enough is there, and read the name and price
        // at that very moment. Two customers after the last item cannot both get it.
        const taken = await Product.updateOne(
          { _id: product, active: true, stock: { $gte: quantity } },
          { $inc: { stock: -quantity } },
          { required: false },
        );
        if (!taken) throw await Order.#whyNotAvailable(product);
        lines.push({ product: taken.id, name: taken.name, unitPriceCents: taken.priceCents, quantity });
      }
    } catch (err) {
      await Order.#releaseStock(lines); // the items that were already taken
      throw err;
    }
    return lines;
  }

  // The reason a product could not be taken: it is gone or hidden, or there is not enough of it.
  static async #whyNotAvailable(productId) {
    const product = await Product.findById(productId, { required: false });
    if (!product?.active) return badRequest(settings.message('productUnavailable'));
    return conflict(settings.message('notEnoughStock', { name: product.name, left: product.stock }));
  }

  // Puts stock back on the shelf. Works for order lines and for stored order items alike.
  static async #releaseStock(lines) {
    for (const { product, quantity } of lines) {
      await Product.updateOne({ _id: product }, { $inc: { stock: quantity } }, { required: false });
    }
  }

  // ---------- Changing the status ----------

  async update({ status, note } = {}, { actor } = {}) {
    if (!actor) throw unauthorized();
    await this.#changeStatus(status, { actor, note });
    // Marking paid by hand is a payment too (cash, a bank transfer): it is recorded as a manual
    // transaction, so the order's money is always in its transactions and can be refunded the same way.
    // (Imported here, not at the top: the transactions module imports this one.)
    if (status === 'paid') {
      const { ManualPayment } = await import('../transactions/index.js');
      await ManualPayment.record(this, { actor, note });
    }
    return this;
  }

  // actor is empty when the system itself cancels an expired order. bySystem: the change follows
  // from something that already happened (a refund went through), so no role check; the actor is
  // still written into the history.
  async #changeStatus(to, { actor, note, bySystem = false }) {
    const from = this.status;
    const roles = TRANSITIONS[from]?.[to];
    if (!roles) throw conflict(settings.message('statusNotAllowed', { from, to }));
    if (actor && !bySystem && !roles.includes(actor.role)) throw forbidden(settings.message('forbidden'));

    // The change applies only if the order still has the status we saw. Two people pressing the
    // button at once cannot both win, and stock below is released exactly once.
    const changed = await this.updateIf(
      { status: from },
      { $set: { status: to }, $push: { statusHistory: { status: to, at: new Date(), by: actor?.id, note } } },
    );
    if (!changed) throw conflict(settings.message('statusChanged'));

    // Back on the shelf: a cancelled order, or one refunded before it was sent. Once shipped, the
    // goods are with the customer, and getting them back is a separate story.
    if (to === 'cancelled' || (to === 'refunded' && from === 'paid')) await Order.#releaseStock(this.items);

    // Tell the customer. For a cancel, say why: the note given, else who did it.
    const EMAILS = { paid: 'order.paid', shipped: 'order.shipped', cancelled: 'order.cancelled' };
    if (EMAILS[to]) {
      const byCustomer = actor && String(actor.id) === String(this.customer);
      const reason = note || settings.message(byCustomer ? 'cancelledByCustomer' : 'cancelledByShop');
      await this.#notify(EMAILS[to], { reason });
    }
  }

  // ---------- Emails to the customer ----------

  // Sends one of the order emails (templates in modules/email-templates). An email that cannot be
  // sent never undoes or breaks the order: the order is the real thing, the email only reports on it.
  async #notify(key, extra = {}) {
    try {
      // The account's email, or the guest's while the order has no account.
      const to = this.customer ? await User.findById(this.customer, { required: false }) : this.guest;
      if (!to || to.deletedAt) return; // a wiped account has no address to write to
      await EmailTemplate.send(key, { to: to.email, vars: { name: to.name, ...this.#emailVars(), ...extra } });
    } catch (err) {
      console.error(`Email ${key} for order ${this.number} was not sent: ${err.message}`);
    }
  }

  // What the order emails can say (the list an admin sees is in SYSTEM_TEMPLATES).
  #emailVars() {
    const a = this.shippingAddress;
    return {
      number: this.number,
      items: this.items.map((item) => `${item.quantity} × ${item.name}  ${formatMoney(item.unitPriceCents * item.quantity)}`).join('\n'),
      subtotal: formatMoney(this.subtotalCents),
      shippingName: this.shipping.name,
      shippingPrice: this.shipping.priceCents ? formatMoney(this.shipping.priceCents) : 'free',
      total: formatMoney(this.totalCents),
      address: [a.name, a.line1, a.line2, `${a.postalCode} ${a.city}, ${a.country}`, a.phone].filter(Boolean).join('\n'),
      // A guest has no login: their link carries the order's guest token.
      orderUrl: this.customer ? settings.link('order', { orderId: this.id }) : settings.link('guestOrder', { orderId: this.id, token: Order.guestToken(this.id) }),
    };
  }

  // Cancels the orders that were not paid in time and returns their stock. Called by the timer
  // in server.js. Returns how many were cancelled.
  static async cancelExpired() {
    const cutoff = new Date(Date.now() - settings.orders.unpaidExpireMinutes * 60_000);
    const { items } = await this.list(
      {
        status: 'pending_payment',
        // payBy is set on every new order (and moved while a payment page is open); orders made
        // before it existed fall back to their age.
        $or: [{ payBy: { $lt: new Date() } }, { payBy: null, createdAt: { $lt: cutoff } }],
      },
      { limit: 100, sort: { createdAt: 1, _id: 1 } },
    );

    let cancelled = 0;
    for (const order of items) {
      try {
        await order.#changeStatus('cancelled', { note: settings.message('orderExpired') });
        cancelled++;
      } catch (err) {
        if (err.status !== 409) throw err; // paid or cancelled by somebody in the meantime: leave it
      }
    }
    return cancelled;
  }

  // Orders are never deleted: they are the record of what was sold. Cancel or refund them.
  async delete() {
    throw new Error('Orders are never deleted: cancel or refund them instead');
  }

  // ---------- Who sees what ----------

  // Customers see only their own orders; staff see all, and may narrow them by customer.
  static listFilter({ status, number, customer } = {}, { actor } = {}) {
    const filter = {};
    if (!actor.isStaff) filter.customer = actor.id;
    else if (customer) filter.customer = customer;
    if (status) filter.status = status;
    if (number) filter.number = number.toUpperCase();
    return filter;
  }

  // One order. Somebody else's order is a 404 for a customer, as if it did not exist.
  // The money is in (a Stripe webhook, or the reconcile job): the system marks the order paid, with
  // an empty "by" in the history, and the customer gets the "paid" email.
  async confirmPayment({ note } = {}) {
    await this.#changeStatus('paid', { note });
  }

  // A refund went through (refunds live in the transactions module). Adds it to the order's
  // refunded money; all of it back = the order is refunded, otherwise the history notes the part.
  // The customer gets the "refunded" email either way.
  async recordRefund({ amountCents, actor, reason }) {
    await this.updateIf({}, { $inc: { refundedCents: amountCents } }); // atomic, reloads the order
    const note = settings.message('refundNote', { amount: formatMoney(amountCents), reason: reason ? `: ${reason}` : '' });
    const all = this.refundedCents >= this.totalCents;
    let statusChanged = false;
    if (all && TRANSITIONS[this.status]?.refunded) {
      try {
        await this.#changeStatus('refunded', { actor, note, bySystem: true });
        statusChanged = true;
      } catch (err) {
        if (err.status !== 409) throw err; // a second refund finishing at the same moment did it
      }
    }
    if (!statusChanged) {
      // A part, or an order that was not a sale any more (cancelled, then paid): only the history.
      await this.updateIf({}, { $push: { statusHistory: { status: this.status, at: new Date(), by: actor?.id, note } } });
    }
    await this.#notify('order.refunded', {
      amount: formatMoney(amountCents),
      refundedTotal: formatMoney(this.refundedCents),
      reason: reason || settings.message('refundNoReason'),
    });
  }

  // A Stripe payment page stays open until expiresAt: the order must not be cancelled before it closes.
  async keepUnpaidUntil(expiresAt) {
    if (this.payBy && this.payBy >= expiresAt) return;
    await this.updateIf({ status: 'pending_payment' }, { $set: { payBy: expiresAt } });
  }

  static async findFor(id, actor) {
    return actor.isStaff ? this.findById(id) : this.findOne({ _id: id, customer: actor.id });
  }

  // ---------- Guests ----------

  // The key to one order for somebody without an account: a signature of the order id with the
  // server's secret (HMAC). Nothing to store, the same in every email, and impossible to make up
  // without the secret. Whoever has the link sees the order, as with any "view your order" email link.
  static guestToken(orderId) {
    return createHmac('sha256', config.JWT_SECRET).update(`guest-order:${orderId}`).digest('base64url');
  }

  // One order by its guest link. A wrong token is a 404, the same as an order that does not exist.
  static async findForGuest(id, token) {
    const expected = /^[0-9a-f]{24}$/i.test(id ?? '') ? Buffer.from(Order.guestToken(id)) : null;
    const given = Buffer.from(String(token ?? ''));
    if (!expected || given.length !== expected.length || !timingSafeEqual(given, expected)) throw notFound('Order');
    return this.findById(id);
  }

  // A user has proven this email is theirs (see Session): their guest orders join their account,
  // with the payments of those orders. Returns how many orders joined.
  static async claimGuestOrders(user) {
    const { items } = await Order.list({ customer: null, 'guest.email': user.email }, { limit: 100, select: { _id: 1 } });
    if (items.length === 0) return 0;
    const ids = items.map((order) => order.id);
    await Order.updateMany({ _id: { $in: ids }, customer: null }, { $set: { customer: user.id } });
    const { Transaction } = await import('../transactions/index.js'); // (transactions imports this module)
    await Transaction.updateMany({ order: { $in: ids }, customer: null }, { $set: { customer: user.id } });
    return ids.length;
  }
}
