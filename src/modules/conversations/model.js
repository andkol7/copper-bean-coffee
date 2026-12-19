import { BaseModel } from '../../lib/BaseModel.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { STAFF_ROLES } from '../users/schema.js';
import { User } from '../users/model.js';
import { ConversationCollection } from './schema.js';

// A conversation with the shop in one channel. Each channel is a class of its own, the same idea
// as payment providers:
//   SiteConversation      (site-conversation.js)      one per customer: the account's Messages, answers also emailed
//   TelegramConversation  (telegram-conversation.js)  one per Telegram chat: answers go to that chat only
// Each has findOrCreate (the conversation a new message goes into); what is the same for all of
// them (state, unread counts, the inbox) is written once here. Import from ./index.js, which loads
// every channel's class. Messages are written through modules/messages.
//   GET   /api/v1/conversations        customers: their website one (or none); staff: the inbox
//   GET   /api/v1/conversations/:id
//   PATCH /api/v1/conversations/:id    { read?, status?, assignee? }  (customers: read only)
export class Conversation extends BaseModel {
  static schema = ConversationCollection;
  static channel; // the value of the channel field, set by each subclass

  // Does the customer read this channel's messages on our website (so their unread count matters)?
  static unreadByCustomerCounted = false;

  // channel -> class. Each channel's file registers its class when it is imported.
  static #channels = {};
  static register(Type) {
    Conversation.#channels[Type.channel] = Type;
  }

  // A conversation read from the database comes back as its channel's class.
  static fromDoc(doc) {
    if (!doc) return null;
    const Type = Conversation.#channels[doc.channel];
    if (!Type) throw new Error(`Conversation ${doc._id}: no class for channel "${doc.channel}" (import conversations from index.js; old data: npm run migrate)`);
    return Type === this ? super.fromDoc(doc) : Type.fromDoc(doc);
  }

  // GET and PATCH /conversations/:id: staff open any conversation; a customer only their own
  // website one (any other id is a 404 for them, also their Telegram one: that talk lives in Telegram).
  static async findVisibleTo(id, actor) {
    if (actor.isStaff) return this.findById(id);
    return this.findOne({ _id: id, customer: actor.id, channel: 'site' });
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

  // A message was saved in this conversation (modules/messages): the thread's head follows it in
  // one atomic step. From the customer: unread for staff, and the conversation is open (again).
  // From the shop (staff or the AI): answered, and unread for the customer where they read here.
  // The first staff reply takes the conversation.
  async recordMessage(message) {
    const Type = this.constructor;
    const fromCustomer = message.author.type === 'customer';
    const update = {
      $set: {
        lastMessageAt: message.createdAt,
        lastMessage: { text: message.text.slice(0, 200), authorType: message.author.type, authorName: message.author.name },
        ...(message.author.type === 'system' ? {} : { status: fromCustomer ? 'open' : 'answered' }),
      },
      $inc: fromCustomer ? { unreadByStaff: 1 } : Type.unreadByCustomerCounted ? { unreadByCustomer: 1 } : {},
    };
    const updated = await Type.updateOne({ _id: this.id }, update);
    if (message.author.type === 'staff' && !updated.assignee) {
      return (await Type.updateOne({ _id: this.id, assignee: null }, { $set: { assignee: message.author.user, assigneeName: message.author.name } }, { required: false })) ?? updated;
    }
    return updated;
  }

  // GET /api/v1/conversations. A customer: their website one. Staff: the inbox, filtered by
  // ?status=open|answered|closed, ?assignee=me|none|<id>, ?customer=<id>, ?unread=true,
  // ?channel=site|telegram.
  static listFilter({ status, assignee, customer, unread, channel } = {}, { actor } = {}) {
    if (!actor.isStaff) return { customer: actor.id, channel: 'site' };
    const filter = channel ? { channel } : {};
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

  static async list(filter, options) {
    const page = await super.list(filter, options);
    return { ...page, items: await Conversation.withPeople(page.items) };
  }

  // One conversation the way the API shows it (GET and PATCH /conversations/:id).
  static async describe(conversation) {
    return (await Conversation.withPeople([conversation]))[0];
  }

  // Each conversation comes with who the customer is (name, email, guest), read in one query, so
  // the inbox shows names that are current, not copies; customer null in a Telegram chat nobody is
  // linked to. Each channel's class adds what is its own (details: Telegram adds the chat).
  static async withPeople(conversations) {
    const userIds = [...new Set(conversations.map((c) => c.customer && String(c.customer)).filter(Boolean))];
    const people = userIds.length ? (await User.list({ _id: { $in: userIds } }, { limit: userIds.length })).items : [];
    const personById = Object.fromEntries(people.map((p) => [p.id, { id: p.id, name: p.name, email: p.email, guest: p.guest ?? false }]));
    const extra = {};
    for (const Type of new Set(conversations.map((c) => c.constructor))) {
      Object.assign(extra, await Type.details(conversations.filter((c) => c.constructor === Type)));
    }
    return conversations.map((c) => ({
      ...c.toJSON(),
      customer: c.customer ? (personById[String(c.customer)] ?? { id: String(c.customer) }) : null,
      ...extra[c.id],
    }));
  }

  // Do we know that the person reading this conversation is its customer (so staff may talk about
  // their orders)? On the website, yes: it is their account.
  async knowsWhoReads() {
    return Boolean(this.customer);
  }

  // What a channel adds to its conversations in the API: { conversationId: { field: value } }.
  static async details(conversations) {
    return {};
  }
}
