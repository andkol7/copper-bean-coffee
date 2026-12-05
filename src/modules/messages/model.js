import { BaseModel } from '../../lib/BaseModel.js';
import { badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { Conversation } from '../conversations/model.js';
import { ConversationCollection } from '../conversations/schema.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { Channel } from './channel.js';
import { MessageCollection } from './schema.js';

// A message in a customer's conversation with the shop. Every message says who created it
// (author: customer, staff, ai or system, with the name at that moment).
//   GET  /api/v1/messages                      a customer: their own; staff: ?conversation=id
//   POST /api/v1/messages { text, order? }     a customer writes to the shop
//   POST /api/v1/messages { text, customer, order? }   staff write to a customer (first, too)
// After saving, the conversation follows (status, unread counts) and the message goes out by
// the channels that want it (email now, Telegram in phase 4). Import from ./index.js, which
// loads the channels.
export class Message extends BaseModel {
  static schema = MessageCollection;
  static required = ['text'];

  async create({ actor } = {}) {
    if (!actor) throw unauthorized();
    // The customer of the conversation: staff name them; a customer is always themselves (a
    // `customer` in their body is ignored, like the owner of an address).
    let customer = actor;
    if (actor.isStaff) {
      if (!this.customer) throw badRequest(settings.message('messageCustomerRequired'));
      customer = await User.findOne({ _id: this.customer, role: 'customer', deletedAt: null }, { required: false });
      if (!customer) throw notFound('Customer');
    }
    // The order it is about must be this customer's.
    if (this.order) {
      const order = await Order.findOne({ _id: this.order, customer: customer.id }, { required: false });
      if (!order) throw notFound('Order');
      this.orderNumber = order.number;
    }

    this.customer = customer.id;
    this.author = actor.isStaff ? { type: 'staff', user: actor.id, name: actor.name } : { type: 'customer', user: actor.id, name: actor.name };
    this.channel = 'site';
    this.conversation = (await Conversation.forCustomer(customer.id)).id;
    await super.create();
    await this.#afterSaving(customer);
    return this;
  }

  // The conversation follows the message, and the message goes out by its channels. The message
  // is already saved: a failure here is logged and never undoes it.
  async #afterSaving(customer) {
    try {
      await Conversation.recordMessage(this.conversation, this);
    } catch (err) {
      console.error(`Conversation of message ${this.id} was not updated: ${err.message}`);
    }
    const deliveries = await Channel.deliver(this, customer);
    if (deliveries.length) await this.update({ deliveries });
  }

  // A customer reads their own conversation; staff read the one they ask for.
  static listFilter({ conversation } = {}, { actor } = {}) {
    if (!actor.isStaff) return { customer: actor.id };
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
