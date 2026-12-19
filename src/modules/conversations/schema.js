import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record class in model.js works on top of it.

// ---------- Conversation ----------

// open:     the customer wrote last, the shop has not answered yet (the inbox shows these first)
// answered: the shop wrote last, waiting for the customer
// closed:   staff closed it; a new message from the customer opens it again
export const CONVERSATION_STATUSES = ['open', 'answered', 'closed'];

// Where a conversation happens. Each channel keeps its own conversations, and answers go back the
// way the customer wrote:
//   site:     one per customer; read and written in the account ("Messages"), the shop's
//             messages are also emailed
//   telegram: one per Telegram chat; the shop's answers go only to that chat. A chat that is not
//             linked to an account yet can write too: then there is no customer (we do not know
//             who it is) until the chat is linked
export const CONVERSATION_CHANNELS = ['site', 'telegram'];

// Everything the shop and a customer said to each other in one channel, from any staff member or
// the AI assistant (phase 5). The messages are their own collection (modules/messages); this
// record is the thread's head: its state and what lists need.
const conversationSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: CONVERSATION_CHANNELS, default: 'site' },
    // Empty only for a Telegram chat that is not linked to an account yet.
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // channel telegram: the chat it happens in.
    telegramChat: { type: mongoose.Schema.Types.ObjectId, ref: 'TelegramChat' },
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

// One website conversation per customer, one conversation per Telegram chat.
conversationSchema.index({ customer: 1 }, { name: 'site_customer', unique: true, partialFilterExpression: { channel: 'site' } });
conversationSchema.index({ telegramChat: 1 }, { unique: true, partialFilterExpression: { telegramChat: { $exists: true } } });
// A customer's conversations in every channel (the CRM, deleting an account).
conversationSchema.index({ customer: 1, lastMessageAt: -1 });
// The inbox: by status, latest message first; "mine": by assignee.
conversationSchema.index({ status: 1, lastMessageAt: -1 });
conversationSchema.index({ assignee: 1, lastMessageAt: -1 });

conversationSchema.plugin(toJSONPlugin);

export const ConversationCollection = mongoose.model('Conversation', conversationSchema);
