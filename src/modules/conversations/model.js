import { BaseModel } from '../../lib/BaseModel.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { STAFF_ROLES } from '../users/schema.js';
import { User } from '../users/model.js';
import { ConversationCollection } from './schema.js';

// A customer's conversation with the shop (one per customer). Messages are written through
// modules/messages; this is the thread's state.
//   GET   /api/v1/conversations        customers: their own (one or none); staff: the inbox
//   GET   /api/v1/conversations/:id
//   PATCH /api/v1/conversations/:id    { read?, status?, assignee? }  (customers: read only)
export class Conversation extends BaseModel {
  static schema = ConversationCollection;
  static required = ['customer'];

  // The customer's conversation, created the first time anybody writes. One atomic upsert, so two
  // first messages at the same moment cannot make two conversations.
  static async forCustomer(customerId) {
    return this.updateOne({ customer: customerId }, { $setOnInsert: { customer: customerId, status: 'open' } }, { upsert: true });
  }

  // One conversation for this user: staff open any, a customer only their own (others: 404).
  static async findFor(id, actor) {
    return actor.isStaff ? this.findById(id) : this.findOne({ _id: id, customer: actor.id });
  }

  // read: the caller has seen the messages (their side's unread count goes to 0).
  // status and assignee: staff only. assignee null takes it off whoever had it.
  async update({ read, status, assignee } = {}, { actor } = {}) {
    if (!actor.isStaff && (status !== undefined || assignee !== undefined)) throw forbidden();
    const changes = {};
    if (read) changes[actor.isStaff ? 'unreadByStaff' : 'unreadByCustomer'] = 0;
    if (status !== undefined) changes.status = status;
    if (assignee === null) Object.assign(changes, { assignee: null, assigneeName: null });
    else if (assignee !== undefined) {
      const person = await User.findOne({ _id: assignee, role: { $in: STAFF_ROLES } }, { required: false });
      if (!person) throw notFound('Staff member');
      Object.assign(changes, { assignee: person.id, assigneeName: person.name });
    }
    return Object.keys(changes).length ? super.update(changes) : this;
  }

  // A message was saved (modules/messages): the thread's head follows it in one atomic step.
  // From the customer: unread for staff, and the conversation is open (again). From the shop (staff
  // or the AI): unread for the customer, and answered. The first staff reply takes the conversation.
  static async recordMessage(conversationId, message) {
    const fromCustomer = message.author.type === 'customer';
    const update = {
      $set: {
        lastMessageAt: message.createdAt,
        lastMessage: { text: message.text.slice(0, 200), authorType: message.author.type, authorName: message.author.name },
        ...(message.author.type === 'system' ? {} : { status: fromCustomer ? 'open' : 'answered' }),
      },
      $inc: fromCustomer ? { unreadByStaff: 1 } : { unreadByCustomer: 1 },
    };
    const conversation = await this.updateOne({ _id: conversationId }, update);
    if (message.author.type === 'staff' && !conversation.assignee) {
      return (await this.updateOne({ _id: conversationId, assignee: null }, { $set: { assignee: message.author.user, assigneeName: message.author.name } }, { required: false })) ?? conversation;
    }
    return conversation;
  }

  // GET /api/v1/conversations. A customer: their own. Staff: the inbox, filtered by
  // ?status=open|answered|closed, ?assignee=me|none|<id>, ?customer=<id>, ?unread=true.
  static listFilter({ status, assignee, customer, unread } = {}, { actor } = {}) {
    if (!actor.isStaff) return { customer: actor.id };
    const filter = {};
    if (status) filter.status = status;
    if (assignee === 'me') filter.assignee = actor.id;
    else if (assignee === 'none') filter.assignee = null;
    else if (assignee) filter.assignee = assignee;
    if (customer) filter.customer = customer;
    if (unread) filter.unreadByStaff = { $gt: 0 };
    return filter;
  }

  static listOptions() {
    return { sort: { lastMessageAt: -1, _id: -1 } };
  }

  // Each conversation comes with who the customer is (name, email, guest), read in one query,
  // so the inbox shows names that are current, not copies.
  static async list(filter, options) {
    const page = await super.list(filter, options);
    const ids = [...new Set(page.items.map((c) => String(c.customer)))];
    const people = ids.length ? (await User.list({ _id: { $in: ids } }, { limit: ids.length })).items : [];
    const byId = Object.fromEntries(people.map((person) => [person.id, { id: person.id, name: person.name, email: person.email, guest: person.guest ?? false }]));
    return { ...page, items: page.items.map((c) => ({ ...c.toJSON(), customer: byId[String(c.customer)] ?? { id: String(c.customer) } })) };
  }
}
