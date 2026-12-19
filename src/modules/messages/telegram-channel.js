import { TelegramChat } from '../telegram/model.js';
import { siteLink } from '../telegram/order-view.js';
import { settings } from '../settings/model.js';
import { Channel } from './channel.js';

// Telegram carries the shop's messages two ways:
//   - a Telegram conversation: the answer goes to that chat, and only there (the person wrote in
//     Telegram, so that is where they wait for it). Telegram lets a bot write only to people who
//     wrote to it first, which is always true here: the conversation started with their message.
//   - a website conversation: a copy to the customer's linked chat, with a button to answer on the
//     website, unless they switched news off on the account page (TelegramChat.forNews). The email
//     goes as well (email-channel.js).
export class TelegramChannel extends Channel {
  static channel = 'telegram';

  static async wants(message, { customer, conversation }) {
    if (message.author.type === 'customer') return false;
    if (conversation.channel === 'telegram') return true;
    return Boolean(customer && !customer.deletedAt && (await TelegramChat.forNews(customer.id)));
  }

  static async send(message, { customer, conversation }) {
    const vars = {
      author: message.author.type === 'staff' ? settings.message('messageSignature', { name: message.author.name }) : message.author.name,
      text: message.text,
      about: message.orderNumber ? settings.message('messageAboutOrder', { number: message.orderNumber }) : '',
    };
    if (conversation.channel === 'telegram') {
      const chat = await TelegramChat.findById(conversation.telegramChat, { required: false });
      if (!chat) throw new Error('The Telegram chat is gone');
      return TelegramChannel.#sent(chat, await chat.send(settings.botText('shopMessage', vars)));
    }
    const chat = await TelegramChat.forNews(customer.id);
    if (!chat) return false; // switched off or unlinked a moment ago
    const site = siteLink(settings.botText('buttonAnswer'), settings.link('messages'));
    // trimEnd: no empty line where {about} is empty (an answer not about an order).
    const text = [settings.botText('siteMessage', vars).trimEnd(), site.line].filter(Boolean).join('\n');
    return TelegramChannel.#sent(chat, await chat.send(text, site.button ? { reply_markup: { inline_keyboard: [[site.button]] } } : {}));
  }

  // TelegramChat#send never throws; tell staff why it did not arrive.
  static #sent(chat, sent) {
    if (sent) return true;
    throw new Error(chat.blockedAt ? 'They blocked the bot' : 'Telegram did not take the message (blocked, or the bot is not set up)');
  }
}

Channel.register(TelegramChannel);
