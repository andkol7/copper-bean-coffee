import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';
import { PAYMENT_PROVIDERS } from '../payment-accounts/schema.js';

// How this module's data is stored in MongoDB. The record classes (model.js and one file per
// provider) work on top of it.

// ---------- Transaction ----------

export const TRANSACTION_TYPES = ['payment', 'refund'];
// pending: started, not finished (a Stripe payment page is open); expired: the page closed unpaid.
export const TRANSACTION_STATUSES = ['pending', 'succeeded', 'failed', 'expired'];

// One movement of money for an order: a payment in or a refund out. An order can have several
// (a payment page that expired and a second one that went through, two partial refunds...).
// The order knows nothing about Stripe: each provider is a class of its own (stripe-payment.js,
// manual-payment.js), chosen by `provider`.
const transactionSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Empty for a payment by a guest link: nobody logged in, so no Stripe customer and no saved cards.
    paymentAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount' },
    type: { type: String, enum: TRANSACTION_TYPES, required: true },
    // Who moved the money, the same as the payment account's provider. A refund has its payment's.
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    status: { type: String, enum: TRANSACTION_STATUSES, default: 'pending' },
    // When it succeeded: the money came in (a payment) or went out (a refund). Sales reports count
    // money by this day, not by when the payment page was opened (createdAt).
    settledAt: { type: Date },
    amountCents: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'amountCents must be a whole number' },
    },
    currency: { type: String, default: 'usd' },
    // A pending payment waits until then (the Stripe page closes).
    expiresAt: { type: Date },
    // What the provider says about this movement, in its own shape, and a COPY of the card used,
    // so deleting a saved card never changes past payments. For Stripe:
    //   { checkoutSessionId: 'cs_...', checkoutUrl, paymentIntentId: 'pi_...', card: { brand, last4 } }
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    // A refund: the payment it gives money back from.
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction' },
    // A payment: how much of it is refunded or being refunded. Pending refunds count too, so two
    // refunds at the same moment can never give back more than was paid.
    refundedCents: { type: Number, default: 0, min: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // empty when Stripe or the system did it
    // For staff only, never shown to the customer: "Made in the Stripe Dashboard", "refund it"...
    note: { type: String, trim: true, maxlength: 500 },
    // A refund: why, as the customer reads it (in the refund email and the order's history).
    reason: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true, minimize: false },
);

// An order's money, newest first; and finding a payment by its Stripe page (from a webhook).
transactionSchema.index({ order: 1, createdAt: -1 });
transactionSchema.index(
  { 'details.checkoutSessionId': 1 },
  { unique: true, partialFilterExpression: { 'details.checkoutSessionId': { $type: 'string' } } },
);

// Sales reports: the money that moved in a period.
transactionSchema.index({ status: 1, settledAt: 1 });

// From Stripe's refund events: the payment by its PaymentIntent, a refund by Stripe's refund id.
transactionSchema.index({ 'details.paymentIntentId': 1 }, { partialFilterExpression: { 'details.paymentIntentId': { $type: 'string' } } });
transactionSchema.index({ 'details.refundId': 1 }, { unique: true, partialFilterExpression: { 'details.refundId': { $type: 'string' } } });

transactionSchema.plugin(toJSONPlugin);

export const TransactionCollection = mongoose.model('Transaction', transactionSchema);
