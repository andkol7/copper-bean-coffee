import { BaseModel } from '../../lib/BaseModel.js';
import { telegramGateway } from '../../lib/telegram.js';
import { settings } from '../settings/model.js';
import { TelegramLink } from './link.js';
import { TelegramChatCollection } from './schema.js';

// A private chat with the bot (see schema.js). Who the person is in the shop is known only after
// they prove it, and only then does the bot show anything private:
//   - a link from the account page (TelegramLink): logged in on the site + pressed Start in Telegram;
//   - a code emailed to the account, sent back to the bot (the same login codes as on the site).
export class TelegramChat extends BaseModel {
  static schema = TelegramChatCollection;
  static required = ['chatId'];

  get linked() {
    return Boolean(this.user);
  }

  // News from the shop (orders, answers on the website) comes here unless switched off on the account page.
  get notifications() {
    return !this.notificationsOffAt;
  }

  // The chat a message came from: created on the first message, refreshed on every next one.
  // Writing to the bot also means it is not blocked any more.
  static async fromMessage({ from, chat }) {
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ');
    return this.updateOne(
      { chatId: chat.id },
      {
        $set: { name, ...(from.username && { username: from.username }) },
        $unset: { blockedAt: 1, ...(!from.username && { username: 1 }) },
        $setOnInsert: { startedAt: new Date() },
      },
      { upsert: true },
    );
  }

  // The chat linked to an account, or null.
  static async ofUser(userId) {
    return this.findOne({ user: userId }, { required: false });
  }

  // The account's chat if it should get news from the shop: linked, news on, bot not blocked; else null.
  static async forNews(userId) {
    const chat = await this.ofUser(userId);
    return chat && chat.notifications && !chat.blockedAt ? chat : null;
  }

  // The switch on the account page.
  async setNotifications(on) {
    const update = on ? { $unset: { notificationsOffAt: 1 } } : { $set: { notificationsOffAt: new Date() } };
    return TelegramChat.updateOne({ _id: this.id }, update);
  }

  // Links this chat to the account. An account has one chat: if another chat had it, that chat is
  // told and unlinked first. Returns the chat as it is now.
  async linkTo(user) {
    const before = await TelegramChat.ofUser(user.id);
    if (before && before.id !== this.id) {
      await before.unlink();
      await before.send(settings.botText('replaced', { email: user.email }));
    }
    return TelegramChat.updateOne({ _id: this.id }, { $set: { user: user.id, linkedAt: new Date() }, $unset: { step: 1 } });
  }

  async unlink() {
    return TelegramChat.updateOne({ _id: this.id }, { $unset: { user: 1, linkedAt: 1, step: 1 } });
  }

  // Where the conversation with the bot stands: { kind: 'email' } or { kind: 'code', email }; null ends it.
  async setStep(step) {
    const update = step ? { $set: { step: { ...step, at: new Date() } } } : { $unset: { step: 1 } };
    return TelegramChat.updateOne({ _id: this.id }, update);
  }

  // Sends a message; true if Telegram took it. Never throws: a message that could not go is logged,
  // and when the person has blocked the bot (403) nothing more is sent until they write again.
  async send(text, extra = {}) {
    if (this.blockedAt) return false;
    try {
      await telegramGateway.call('sendMessage', { chat_id: this.chatId, text, ...extra });
      return true;
    } catch (err) {
      if (err.code === 403) {
        this.blockedAt = new Date();
        await TelegramChat.updateOne({ _id: this.id }, { $set: { blockedAt: this.blockedAt } }, { required: false });
      }
      console.error(`Telegram message to chat ${this.chatId} was not sent: ${err.message}`);
      return false;
    }
  }

  // A deleted account: its chat is not linked any more, and its open links stop working.
  static async forgetUser(userId) {
    await this.updateMany({ user: userId }, { $unset: { user: 1, linkedAt: 1, step: 1 } });
    await TelegramLink.deleteMany({ user: userId });
  }
}
