import { BaseModel } from '../../lib/BaseModel.js';
import { badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { Conversation, SiteConversation, TelegramConversation } from '../conversations/index.js';
import { ConversationCollection } from '../conversations/schema.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { Channel } from './channel.js';
import { MessageCollection } from './schema.js';

// A message in a conversation with the shop. Every message says who created it (author:
// customer, staff, ai or system, with the name at that moment).
//   GET  /api/v1/messages                      a customer: their website conversation; staff: ?conversation=id
//   POST /api/v1/messages { text, order? }     a customer writes to the shop (on the website)
//   POST /api/v1/messages { text, conversation, order? }   staff answer in that conversation (website or Telegram)
//   POST /api/v1/messages { text, customer, order? }       staff write to a customer's website conversation (first, too)
// A message written in Telegram comes through the bot (Message.fromTelegram).
// After saving, the conversation follows (status, unread counts) and the message goes out by
// the channels that want it (email for website conversations, Telegram for Telegram ones).
// Import from ./index.js, which loads the channels.
export class Message extends BaseModel {
  static schema = MessageCollection;
  static required = ['text'];

  async create({ actor } = {}) {
    if (!actor) throw unauthorized();
    let customer = actor;
    let conversation;
    if (actor.isStaff) {
      // Staff answer in a conversation (any channel), or write to a customer on the website.
      if (this.conversation) {
        conversation = await Conversation.findById(this.conversation);
        customer = conversation.customer ? await User.findOne({ _id: conversation.customer, deletedAt: null }, { required: false }) : null;
      } else {
        if (!this.customer) throw badRequest(settings.message('messageCustomerRequired'));
        customer = await User.findOne({ _id: this.customer, role: 'customer', deletedAt: null }, { required: false });
        if (!customer) throw notFound('Customer');
      }
    }
    // A customer always writes in their own website conversation (`customer` or `conversation`
    // in their body is ignored, like the owner of an address).
    conversation ??= await SiteConversation.findOrCreate(customer.id);

    // The order it is about must be this customer's, and the conversation must be one where we know
    // who reads it (a Telegram chat that is not linked to the account now: no orders).
    if (this.order) {
      const order = customer && (await conversation.knowsWhoReads()) && (await Order.findOne({ _id: this.order, customer: customer.id }, { required: false }));
      if (!order) throw notFound('Order');
      this.orderNumber = order.number;
    }

    this.customer = customer?.id;
    this.author = actor.isStaff ? { type: 'staff', user: actor.id, name: actor.name } : { type: 'customer', user: actor.id, name: actor.name };
    await this.#save(conversation, customer);
    return this;
  }

  // A message the person wrote in a Telegram chat (the bot calls this). The customer is the
  // chat's account if it is linked; otherwise the message has only the name Telegram gave.
  //   → { message, conversation (as it was before this message) }
  static async fromTelegram(chat, text) {
    const conversation = await TelegramConversation.findOrCreate(chat);
    const customer = chat.user ? await User.findOne({ _id: chat.user, deletedAt: null }, { required: false }) : null;
    const message = new Message({
      text: text.slice(0, 2000),
      customer: customer?.id,
      author: { type: 'customer', ...(customer ? { user: customer.id } : {}), name: customer?.name ?? chat.name ?? chat.username ?? 'Telegram user' },
    });
    await message.#save(conversation, customer);
    return { message, conversation };
  }

  // Saves the message in the conversation; then the conversation follows it, and the message goes
  // out by its channels. A failure after saving is logged and never undoes the message.
  async #save(conversation, customer) {
    this.conversation = conversation.id;
    this.channel = conversation.channel;
    await super.create();
    try {
      await conversation.recordMessage(this);
    } catch (err) {
      console.error(`Conversation of message ${this.id} was not updated: ${err.message}`);
    }
    const deliveries = await Channel.deliver(this, { customer, conversation });
    if (deliveries.length) await this.update({ deliveries });
  }

  // A Telegram chat was linked to an account: its conversation and the messages written before
  // that become the account's (the person proved the account is theirs).
  static async joinTelegramChat(chat) {
    const conversation = await TelegramConversation.joinChat(chat);
    if (!conversation) return;
    await Message.updateMany({ conversation: conversation.id, 'author.type': 'customer', 'author.user': { $exists: false } }, { $set: { 'author.user': chat.user } });
    await Message.updateMany({ conversation: conversation.id, customer: { $exists: false } }, { $set: { customer: chat.user } });
  }

  // A customer reads their own website conversation; staff read the one they ask for.
  static listFilter({ conversation } = {}, { actor } = {}) {
    if (!actor.isStaff) return { customer: actor.id, channel: 'site' };
    if (!conversation) throw badRequest(settings.message('messageConversationRequired'));
    return { conversation };
  }

  // What a customer sees: who wrote and what, not how it was delivered.
  static listOptions(query, { actor } = {}) {
    return actor.isStaff ? {} : { select: '-deliveries' };
  }

  // When an account is deleted, its conversation goes with it: messages are personal data.
  static async forgetCustomer(customerId) {
    await ConversationCollection.deleteMany({ customer: customerId });
    return Message.deleteMany({ customer: customerId });
  }
}
