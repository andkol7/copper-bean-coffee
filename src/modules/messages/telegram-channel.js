import { TelegramChat } from '../telegram/model.js';
import { settings } from '../settings/model.js';
import { Channel } from './channel.js';

// Telegram: the shop's answers in a Telegram conversation go to that chat, and only there (the
// person wrote in Telegram, so that is where they wait for the answer). Telegram lets a bot write
// only to people who wrote to it first, which is always true here: the conversation started with
// their message.
export class TelegramChannel extends Channel {
  static channel = 'telegram';

  static wants(message, { conversation }) {
    return message.author.type !== 'customer' && conversation.channel === 'telegram';
  }

  static async send(message, { conversation }) {
    const chat = await TelegramChat.findById(conversation.telegramChat, { required: false });
    if (!chat) throw new Error('The Telegram chat is gone');
    const text = settings.botText('shopMessage', {
      author: message.author.type === 'staff' ? settings.message('messageSignature', { name: message.author.name }) : message.author.name,
      text: message.text,
      about: message.orderNumber ? settings.message('messageAboutOrder', { number: message.orderNumber }) : '',
    });
    if (await chat.send(text)) return true;
    // TelegramChat#send never throws; tell staff why it did not arrive.
    throw new Error(chat.blockedAt ? 'They blocked the bot' : 'Telegram did not take the message (blocked, or the bot is not set up)');
  }
}

Channel.register(TelegramChannel);
