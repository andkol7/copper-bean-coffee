import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes in model.js work on top of it.

// ---------- StripeEvent ----------

// Every webhook event Stripe sent us, by Stripe's own event id: a record of what came in and what
// we did with it, and the quick answer to "seen it already?" when Stripe sends one again (it does:
// at-least-once delivery). Kept 30 days.
const stripeEventSchema = new mongoose.Schema(
  {
    _id: { type: String }, // Stripe's event id, evt_...
    type: { type: String, required: true },
    // What handling it came to: 'paid', 'already', 'expired', 'ignored'...
    outcome: { type: String },
    receivedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { versionKey: false },
);

stripeEventSchema.plugin(toJSONPlugin);

export const StripeEventCollection = mongoose.model('StripeEvent', stripeEventSchema);
