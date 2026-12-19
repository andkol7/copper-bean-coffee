import { BaseModel } from '../../lib/BaseModel.js';
import { conflict, unauthorized } from '../../lib/errors.js';
import { formatMoney } from '../../lib/template.js';
import { events } from '../../lib/events.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { TransactionCollection } from './schema.js';

// One movement of money for an order: a payment in or a refund out. See schema.js for the fields.
//
// A payment is a class of its provider, each in its own file:
//   stripe-payment.js  StripePayment  a card through a Stripe payment page
//   manual-payment.js  ManualPayment  money an admin records by hand
// Both have refund(): what every refund needs (the money reserved, the record, the order told) is
// written once here, and each provider adds only its own step, sendRefund(). A new provider
// (NMI, say) is one more file with that class; orders and the refund route stay as they are.
// A refund itself is a plain Transaction of type refund, pointing at its payment.
export class Transaction extends BaseModel {
  static schema = TransactionCollection;

  // provider -> class. Each provider's file registers its class when it is imported; index.js
  // imports them all, which is why the rest of the code imports this module from index.js.
  static #providers = {};
  static register(Type) {
    Transaction.#providers[Type.provider] = Type;
  }

  // A payment read from the database comes back as its provider's class, so payment.refund()
  // does the right thing whatever the provider. Refunds stay plain Transactions. A payment whose
  // provider has no class is an error at once, not a half-working record that fails later.
  static fromDoc(doc) {
    if (!doc) return null;
    let Type = Transaction;
    if (doc.type === 'payment') {
      Type = Transaction.#providers[doc.provider];
      if (!Type) throw new Error(`Payment ${doc._id}: no class for provider "${doc.provider}" (import transactions from index.js; old data: npm run migrate)`);
    }
    return Type === this ? super.fromDoc(doc) : Type.fromDoc(doc);
  }

  // GET /api/v1/transactions?order=id&type=payment. Customers see only their own orders' money.
  static listFilter({ order, type, status } = {}, { actor } = {}) {
    const filter = {};
    if (!actor.isStaff) filter.customer = actor.id;
    if (order) filter.order = order;
    if (type) filter.type = type;
    if (status) filter.status = status;
    return filter;
  }

  // Staff notes stay with the staff: customers get their transactions without them.
  static listOptions(query, { actor } = {}) {
    return actor?.isStaff ? {} : { select: '-note' };
  }

  // A payment by its id, as its provider's class. 404 when there is none.
  static async findPayment(id) {
    return Transaction.findOne({ _id: id, type: 'payment' });
  }

  // ---------- Refunds: called on a payment ----------

  // POST /api/v1/refunds { paymentId, amountCents?, reason? } (admin). No amount = everything left.
  // The money is reserved on the payment first, atomically, so two refunds at once cannot return
  // more than was paid; the provider is asked next; the order follows once the refund went through.
  // Returns the refund.
  async refund({ amountCents, reason, actor } = {}) {
    if (!actor) throw unauthorized();
    if (this.type !== 'payment' || this.status !== 'succeeded') throw conflict(settings.message('refundNotPossible'));

    const refund = await this.startRefund({ amountCents: amountCents ?? this.amountCents - this.refundedCents, reason, createdBy: actor.id });
    let result;
    try {
      result = await this.sendRefund(refund);
    } catch (err) {
      // The provider's own words go into the record; the error the admin gets is already ours.
      await this.finishRefund(refund, 'failed', { failure: String(err.cause?.message ?? err.message).slice(0, 500) });
      throw err;
    }
    if (result.details) await refund.updateIf({}, { $set: detailsSet(result.details) });
    await this.finishRefund(refund, result.status);
    return refund;
  }

  // The provider's step: give the money back. Each provider class has its own. Returns
  // { status: 'succeeded' | 'pending' | 'failed', details? } in our words; details are the
  // provider's (Stripe's refund id) and go into the refund's details.
  async sendRefund() {
    throw conflict(settings.message('refundNotPossible'));
  }

  // Reserves the amount on this payment and saves a pending refund for it. reason: for the
  // customer; note: for staff only. `outside`: the money
  // already went back elsewhere (a refund made in the Stripe Dashboard), so it is recorded even
  // when it does not fit. Used by refund() and by providers that hear of outside refunds.
  async startRefund({ amountCents, reason, note, createdBy, details = {}, outside = false }) {
    if (!(amountCents > 0) || !(await this.#reserve(amountCents, { outside }))) {
      const fresh = await Transaction.findById(this.id);
      throw conflict(settings.message('refundTooLarge', { left: formatMoney(fresh.amountCents - fresh.refundedCents) }));
    }
    try {
      return await new Transaction({
        order: this.order,
        customer: this.customer,
        paymentAccount: this.paymentAccount,
        provider: this.provider,
        payment: this.id,
        type: 'refund',
        status: 'pending',
        amountCents,
        currency: this.currency,
        createdBy,
        reason,
        note,
        details,
      }).create();
    } catch (err) {
      await this.#release(amountCents);
      throw err;
    }
  }

  // A refund's final word: succeeded (the order records it, the customer is told) or failed (the
  // reserved money is free again). Only the first call changes anything, so the provider's answer,
  // its webhook and the reconcile job may all report it. Returns what it came to.
  async finishRefund(refund, status, { failure } = {}) {
    if (status !== 'succeeded' && status !== 'failed') return 'pending';
    const set = { status, ...(status === 'succeeded' ? { settledAt: new Date() } : {}), ...(failure ? { 'details.failure': failure } : {}) };
    if (!(await refund.updateIf({ status: 'pending' }, { $set: set }))) return 'already';
    if (status === 'failed') {
      await this.#release(refund.amountCents);
      return 'refund-failed';
    }
    await events.emit('refund.succeeded', { refund });
    const order = await Order.findById(refund.order);
    await order.recordRefund({ amountCents: refund.amountCents, actor: refund.createdBy ? { id: refund.createdBy } : null, reason: refund.reason });
    return 'refunded';
  }

  // Takes the amount off what can still be refunded, only if that much is left. Atomic.
  async #reserve(amountCents, { outside = false } = {}) {
    const fits = { $expr: { $lte: [{ $add: [{ $ifNull: ['$refundedCents', 0] }, amountCents] }, '$amountCents'] } };
    return Transaction.updateOne({ _id: this.id, ...(outside ? {} : fits) }, { $inc: { refundedCents: amountCents } }, { required: false });
  }

  async #release(amountCents) {
    await Transaction.updateOne({ _id: this.id }, { $inc: { refundedCents: -amountCents } }, { required: false });
  }
}

// { refundId: 're_1' } -> { 'details.refundId': 're_1' }: sets those keys, keeps the others.
function detailsSet(details) {
  return Object.fromEntries(Object.entries(details).map(([key, value]) => [`details.${key}`, value]));
}
