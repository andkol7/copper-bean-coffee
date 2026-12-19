import { Conversation } from './model.js';

// A conversation on the website: one per customer, read and written in the account (Messages);
// the shop's messages are also emailed (messages/email-channel.js). Staff may write first.
export class SiteConversation extends Conversation {
  static channel = 'site';
  static unreadByCustomerCounted = true; // the account's header shows the count

  // The customer's website conversation, created the first time anybody writes. One atomic
  // upsert, so two first messages at the same moment cannot make two.
  static async findOrCreate(customerId) {
    const { record } = await this.upsert({ customer: customerId, channel: this.channel }, { $setOnInsert: { status: 'open' } });
    return record;
  }
}

Conversation.register(SiteConversation);
