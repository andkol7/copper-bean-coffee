import { TelegramChat } from '../telegram/model.js';
import { Conversation } from './model.js';

// A conversation in a Telegram chat: one per chat, started by the person's first message (Telegram
// does not let the bot write first); the shop's answers go to that chat only
// (messages/telegram-channel.js). A chat that is not linked to an account has no customer: staff
// see it as "not linked" until the chat is linked (joinChat).
export class TelegramConversation extends Conversation {
  static channel = 'telegram';

  // The chat's conversation, created by its first message (one atomic upsert). The customer is
  // the chat's account if it is linked. Returned as it was before the new message, so the bot can
  // tell a first message.
  static async findOrCreate(chat) {
    const { record } = await this.upsert(
      { telegramChat: chat.id },
      { $setOnInsert: { channel: this.channel, status: 'open', ...(chat.user ? { customer: chat.user } : {}) } },
    );
    return record;
  }

  // The chat was linked to an account: its conversation is that account's now. Null if the chat
  // never wrote to the shop.
  static async joinChat(chat) {
    return this.updateOne({ telegramChat: chat.id }, { $set: { customer: chat.user } }, { required: false });
  }

  // Only while the chat is linked to this conversation's customer: after /unlink the conversation
  // keeps its history and customer, but nobody proves any more that the chat is theirs.
  async knowsWhoReads() {
    if (!this.customer) return false;
    const chat = await TelegramChat.findById(this.telegramChat, { required: false });
    return Boolean(chat?.user) && String(chat.user) === String(this.customer);
  }

  // The inbox shows who is in the chat: Telegram's name, @username, linked, blocked the bot.
  static async details(conversations) {
    const chatIds = [...new Set(conversations.map((c) => String(c.telegramChat)))];
    const chats = (await TelegramChat.list({ _id: { $in: chatIds } }, { limit: chatIds.length })).items;
    const byId = Object.fromEntries(chats.map((chat) => [chat.id, { name: chat.name, username: chat.username, linked: Boolean(chat.user), blocked: Boolean(chat.blockedAt) }]));
    return Object.fromEntries(conversations.map((c) => [c.id, { telegramChat: undefined, telegram: byId[String(c.telegramChat)] ?? { linked: false, gone: true } }]));
  }
}

Conversation.register(TelegramConversation);
