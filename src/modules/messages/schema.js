import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes work on top of it.

// ---------- Message ----------

// Who wrote it: the customer, a staff member, the AI assistant (phase 5), or the shop itself.
export const AUTHOR_TYPES = ['customer', 'staff', 'ai', 'system'];
// Ways a message travels. As a message's channel: the channel of its conversation (site: the
// account's Messages; telegram: a Telegram chat). As a delivery: where the shop sent it (email for
// site conversations, telegram for Telegram ones).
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
    // Empty in a Telegram chat that is not linked yet; filled in when it is linked.
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    author: { type: authorSchema, required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    // The channel of its conversation: site or telegram (a customer's account shows only site).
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
