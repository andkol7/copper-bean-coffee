import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes work on top of it.

// ---------- TelegramChat ----------

// A private chat with the bot. It exists as soon as somebody writes to the bot, before (or without)
// a shop account; `user` is set once they prove which account is theirs (a link from the account
// page, or a code sent to the account's email). One account has at most one chat.
const telegramChatSchema = new mongoose.Schema(
  {
    // In a private chat Telegram's chat id is the person's Telegram id. Up to 52 bits: a Number holds it.
    chatId: { type: Number, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // As Telegram gave them in the last message; the person can change both at any time, so
    // they are only for showing, never for finding anybody.
    username: { type: String },
    name: { type: String },
    startedAt: { type: Date, default: Date.now },
    linkedAt: { type: Date },
    // Telegram answered 403 (the person blocked the bot): nothing is sent until they write again.
    blockedAt: { type: Date },
    // The person switched news from the shop off on the account page (no date = news on).
    notificationsOffAt: { type: Date },
    // Where a conversation with the bot stands: waiting for an email, then for the code sent to it.
    step: {
      kind: { type: String, enum: ['email', 'code'] },
      email: { type: String },
      at: { type: Date },
    },
    // Email codes asked for from this chat in the current hour (settings.telegram.codesPerHour):
    // on the site the limit is per IP address, and the bot has no IP to go by.
    codes: {
      since: { type: Date },
      count: { type: Number },
    },
    // Messages to the shop from this chat in the current hour (settings.telegram.messagesPerHour),
    // so a stranger cannot flood the inbox.
    sent: {
      since: { type: Date },
      count: { type: Number },
    },
  },
  { timestamps: true },
);

// One chat per account; chats without an account do not take part (partial index).
telegramChatSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { user: { $exists: true } } });

telegramChatSchema.plugin(toJSONPlugin, { hide: ['step', 'codes', 'sent'] });

export const TelegramChatCollection = mongoose.model('TelegramChat', telegramChatSchema);

// ---------- TelegramLink ----------

// A one-time link from the account page to the bot: https://t.me/<bot>?start=<token>. Only the
// sha256 of the token is stored (like refresh tokens), so the database alone cannot be used to
// link somebody's account. Deleted when used; MongoDB removes expired ones (TTL).
const telegramLinkSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true },
);

telegramLinkSchema.plugin(toJSONPlugin, { hide: ['tokenHash'] });

export const TelegramLinkCollection = mongoose.model('TelegramLink', telegramLinkSchema);

// ---------- TelegramUpdate ----------

// Every update Telegram sent, by its update_id: the answer to "seen it already?" when Telegram sends
// one again (it retries until it gets a 200). Kept 2 days.
const telegramUpdateSchema = new mongoose.Schema(
  {
    _id: { type: Number }, // Telegram's update_id
    outcome: { type: String },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { versionKey: false },
);

telegramUpdateSchema.plugin(toJSONPlugin);

export const TelegramUpdateCollection = mongoose.model('TelegramUpdate', telegramUpdateSchema);
