import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record class in model.js works on top of it.

// ---------- Conversation ----------

// open:     the customer wrote last, the shop has not answered yet (the inbox shows these first)
// answered: the shop wrote last, waiting for the customer
// closed:   staff closed it; a new message from the customer opens it again
export const CONVERSATION_STATUSES = ['open', 'answered', 'closed'];

// One conversation per customer: everything the shop and the customer said to each other, from
// any staff member, the AI assistant (phase 5), on any channel. The messages are their own
// collection (modules/messages); this record is the thread's head: its state and what lists need.
const conversationSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    status: { type: String, enum: CONVERSATION_STATUSES, default: 'open' },
    // The staff member looking after it, so two people do not answer at once. Set by the first
    // staff reply, or by hand. The name is a copy, for lists.
    assignee: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    assigneeName: { type: String },
    lastMessageAt: { type: Date },
    // The start of the last message, for lists.
    lastMessage: {
      text: { type: String },
      authorType: { type: String },
      authorName: { type: String },
    },
    // Messages the other side has not read yet.
    unreadByCustomer: { type: Number, default: 0, min: 0 },
    unreadByStaff: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

// The inbox: by status, latest message first; "mine": by assignee.
conversationSchema.index({ status: 1, lastMessageAt: -1 });
conversationSchema.index({ assignee: 1, lastMessageAt: -1 });

conversationSchema.plugin(toJSONPlugin);

export const ConversationCollection = mongoose.model('Conversation', conversationSchema);
