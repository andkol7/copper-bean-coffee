import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes work on top of it.

// ---------- Message ----------

// Who wrote it: the customer, a staff member, the AI assistant (phase 5), or the shop itself.
export const AUTHOR_TYPES = ['customer', 'staff', 'ai', 'system'];
// Ways a message travels. site: written or read on the website (stored here is "delivered" there);
// email: sent to the customer's inbox; telegram: phase 4.
export const CHANNELS = ['site', 'email', 'telegram'];
export const DELIVERY_STATUSES = ['sent', 'skipped', 'failed'];

// Every message says who created it, as it was at that moment (a copy, like a signature).
const authorSchema = new mongoose.Schema(
  {
    type: { type: String, enum: AUTHOR_TYPES, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // empty for ai and system
    name: { type: String, required: true },
  },
  { _id: false },
);

// Where the shop sent the message beyond the website, and what came of it. A delivery that failed
// does not undo the message: the customer still sees it in their account.
const deliverySchema = new mongoose.Schema(
  {
    channel: { type: String, enum: CHANNELS, required: true },
    status: { type: String, enum: DELIVERY_STATUSES, required: true },
    at: { type: Date, required: true },
    error: { type: String },
  },
  { _id: false },
);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true },
    // The customer of the conversation (a copy, so a customer's messages are found without a join).
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    author: { type: authorSchema, required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    // Where it was written: on the website, or (phase 4) in Telegram.
    channel: { type: String, enum: CHANNELS, default: 'site' },
    // The order it is about, if any (the number is a copy, for showing it).
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    orderNumber: { type: String },
    deliveries: { type: [deliverySchema], default: [] },
  },
  { timestamps: true },
);

// A conversation's messages, newest first; a customer's messages (deleting an account).
messageSchema.index({ conversation: 1, createdAt: -1 });
messageSchema.index({ customer: 1, createdAt: -1 });

messageSchema.plugin(toJSONPlugin);

export const MessageCollection = mongoose.model('Message', messageSchema);
