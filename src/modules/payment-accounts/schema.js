import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes in model.js work on top of it.

// ---------- PaymentAccount ----------

// stripe: cards through Stripe. manual: money an admin records by hand (a bank transfer, cash).
export const PAYMENT_PROVIDERS = ['stripe', 'manual'];

// A customer's account with one way of paying: one per customer and provider. What the provider needs
// lives in `data`, in the provider's own shape, so the User knows nothing about Stripe:
//   stripe: { stripeCustomerId: 'cus_...', cards: [{ id: 'pm_...', brand, last4, expMonth, expYear }] }
//   manual: {}
// Card numbers never reach this server: Stripe keeps them, we keep ids and the last 4 digits.
const paymentAccountSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);

paymentAccountSchema.index({ customer: 1, provider: 1 }, { unique: true });

paymentAccountSchema.plugin(toJSONPlugin);

export const PaymentAccountCollection = mongoose.model('PaymentAccount', paymentAccountSchema);
