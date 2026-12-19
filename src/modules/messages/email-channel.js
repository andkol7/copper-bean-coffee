import { EmailTemplate } from '../email-templates/model.js';
import { settings } from '../settings/model.js';
import { Channel } from './channel.js';

// Email: every message from the shop (staff or the AI) in a website conversation goes to the
// customer's inbox with its full text and a link to answer on the website. Only out: answers by
// email are not read (no inbound mail); the customer answers on the website. (Telegram
// conversations are answered in Telegram only: telegram-channel.js.)
// A guest has no password, but the link works for them too: the website asks them to log in with
// a code sent to this email, which turns the guest into an account with this conversation.
export class EmailChannel extends Channel {
  static channel = 'email';

  static wants(message, { customer, conversation }) {
    return message.author.type !== 'customer' && conversation.channel === 'site' && Boolean(customer) && !customer.deletedAt;
  }

  static async send(message, { customer }) {
    return EmailTemplate.send('message.new', {
      to: customer.email,
      vars: {
        name: customer.name,
        // A staff member signs as a person of the shop: 'Olena from Copper Bean Coffee'.
        author: message.author.type === 'staff' ? settings.message('messageSignature', { name: message.author.name }) : message.author.name,
        text: message.text,
        about: message.orderNumber ? settings.message('messageAboutOrder', { number: message.orderNumber }) : '',
        replyUrl: settings.link('messages'),
      },
    });
  }
}

Channel.register(EmailChannel);
