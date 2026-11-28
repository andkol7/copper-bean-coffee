import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes in model.js work on top of it.

// ---------- Transaction ----------

export const TRANSACTION_TYPES = ['payment', 'refund'];
// pending: started, not finished (a Stripe payment page is open); expired: the page closed unpaid.
export const TRANSACTION_STATUSES = ['pending', 'succeeded', 'failed', 'expired'];

// One movement of money for an order: a payment in or a refund out. An order can have several
// (a payment page that expired and a second one that went through, two partial refunds...).
// The order knows nothing about Stripe; which provider it was is the PaymentAccount's business.
const transactionSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    paymentAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAccount', required: true },
    type: { type: String, enum: TRANSACTION_TYPES, required: true },
    status: { type: String, enum: TRANSACTION_STATUSES, default: 'pending' },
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
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // empty when Stripe or the system did it
    note: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true, minimize: false },
);

// An order's money, newest first; and finding a payment by its Stripe page (from a webhook).
transactionSchema.index({ order: 1, createdAt: -1 });
transactionSchema.index(
  { 'details.checkoutSessionId': 1 },
  { unique: true, partialFilterExpression: { 'details.checkoutSessionId': { $type: 'string' } } },
);

transactionSchema.plugin(toJSONPlugin);

export const TransactionCollection = mongoose.model('Transaction', transactionSchema);
