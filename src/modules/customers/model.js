import mongoose from 'mongoose';
import { escapeRegex } from '../../lib/validation.js';
import { Address } from '../addresses/model.js';
import { Message } from '../messages/index.js';
import { Note } from '../notes/model.js';
import { OrderCollection, PAID_STATUSES, SPENT_STATUSES } from '../orders/schema.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';

// A customer is not a separate collection: it is a User with the role customer. This class is the
// CRM's read-only view of them, adding what the shop knows about each one from their orders:
//   orders       how many orders they placed (any status)
//   spentCents   the money of their paid, shipped and completed orders, less refunds
//   lastOrderAt  when they last ordered
// The card adds what they bought, the money in more detail, and a timeline of what happened.
// Editing a customer goes through /api/v1/users (admin); notes are their own module (notes).
// Guests (who ordered without an account) are users too, with guest: true, so they are here as well.
export class Customer extends User {
  // GET /api/v1/customers?q=ann. Wiped accounts are left out of the list (see User.delete).
  static listFilter({ q } = {}) {
    const filter = { role: 'customer', deletedAt: null };
    if (q) {
      const pattern = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ email: pattern }, { name: pattern }];
    }
    return filter;
  }

  // ?sort=newest|name|spent|orders|last_order. _id breaks ties, so pages never repeat or skip.
  static listOptions({ sort = 'newest' } = {}) {
    const SORTS = {
      newest: { createdAt: -1, _id: -1 },
      name: { name: 1, _id: 1 },
      spent: { 'stats.spentCents': -1, _id: -1 },
      orders: { 'stats.orders': -1, _id: -1 },
      last_order: { 'stats.lastOrderAt': -1, _id: -1 },
    };
    return { sort: SORTS[sort] };
  }

  // The list with statistics, worked out by MongoDB in ONE aggregation, not one query per customer:
  // for each user it joins their orders ($lookup, which uses the { customer, createdAt } index on
  // orders) and sums them up ($group). Sorting by money spent works across all pages because the
  // database sorts after the sums are known.
  static async list(filter = {}, { page = 1, limit = 20, sort = { createdAt: -1, _id: -1 } } = {}) {
    const [result] = await this.aggregate([
      { $match: filter },
      {
        $lookup: {
          from: OrderCollection.collection.name,
          localField: '_id',
          foreignField: 'customer',
          pipeline: [Customer.#statsGroup()],
          as: 'stats',
        },
      },
      { $addFields: { stats: { $ifNull: [{ $first: '$stats' }, Customer.#noStats()] } } },
      { $project: { email: 1, name: 1, phone: 1, guest: 1, createdAt: 1, stats: { orders: 1, spentCents: 1, lastOrderAt: 1 } } },
      { $sort: sort },
      { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'count' }] } },
    ]);

    const total = result.total[0]?.count ?? 0;
    const items = result.items.map(({ _id, ...customer }) => ({ id: String(_id), ...customer }));
    return { items, page, limit, total, pages: Math.ceil(total / limit) };
  }

  // GET /api/v1/customers/:id: the card in the CRM. A user who is not a customer is a 404 here.
  // A wiped account still opens, so staff can see the history behind its orders.
  //   stats       orders, spent, refunded, average order, first and last order
  //   purchases   what they bought: per product, how many, for how much, when last
  //   timeline    what happened, newest first: every status change of their orders, and the notes
  static async profile(id) {
    const customer = await this.findOne({ _id: id, role: 'customer' });
    // An aggregation is sent to MongoDB as it is: Mongoose does not turn the id text into an
    // ObjectId here the way it does in find(), so it is done by hand.
    const customerId = new mongoose.Types.ObjectId(customer.id);
    const [[stats], purchases, timeline, recent, addresses] = await Promise.all([
      Order.aggregate([{ $match: { customer: customerId } }, Customer.#statsGroup()]),
      Customer.#purchases(customerId),
      Customer.#timeline(customerId),
      Order.list({ customer: customer.id }, { limit: settings.customers.recentOrders }),
      Address.list({ user: customer.id }, { limit: settings.addresses.maxPerUser }),
    ]);
    const { _id, ...numbers } = stats ?? Customer.#noStats();
    numbers.averageOrderCents = numbers.paidOrders ? Math.round(numbers.paidCents / numbers.paidOrders) : 0; // before refunds
    return { ...customer.toJSON(), stats: numbers, purchases, timeline, recentOrders: recent.items, addresses: addresses.items };
  }

  // What they bought: the items of their paid, shipped and completed orders, summed per product,
  // the biggest money first. The name is the one on their latest order (products can be renamed).
  static async #purchases(customerId) {
    const rows = await Order.aggregate([
      { $match: { customer: customerId, status: { $in: SPENT_STATUSES } } },
      { $sort: { createdAt: 1 } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product',
          name: { $last: '$items.name' },
          quantity: { $sum: '$items.quantity' },
          spentCents: { $sum: { $multiply: ['$items.unitPriceCents', '$items.quantity'] } },
          orders: { $sum: 1 },
          lastBoughtAt: { $max: '$createdAt' },
        },
      },
      { $sort: { spentCents: -1, _id: 1 } },
      { $limit: settings.customers.topProducts },
    ]);
    return rows.map(({ _id, ...row }) => ({ product: String(_id), ...row }));
  }

  // Newest first: each status change of each of their orders (placed, paid, shipped, refunded...,
  // with its note) and the staff notes. Who did it: the customer, a named staff member, or the shop
  // itself (Stripe's webhook, an expired order). And the messages of their conversation.
  static async #timeline(customerId) {
    const limit = settings.customers.timelineEvents;
    const [steps, notes, messages] = await Promise.all([
      Order.aggregate([
        { $match: { customer: customerId } },
        { $unwind: '$statusHistory' },
        { $sort: { 'statusHistory.at': -1 } },
        { $limit: limit },
        { $project: { _id: 0, order: '$_id', number: 1, step: '$statusHistory' } },
      ]),
      Note.list({ customer: customerId }, { limit, sort: { createdAt: -1, _id: -1 } }),
      Message.list({ customer: customerId }, { limit }),
    ]);

    // The names of the staff in those steps, in one query.
    const staffIds = [...new Set(steps.map(({ step }) => step.by && String(step.by)).filter((by) => by && by !== String(customerId)))];
    const staff = staffIds.length ? (await User.list({ _id: { $in: staffIds } }, { limit: staffIds.length })).items : [];
    const names = Object.fromEntries(staff.map((person) => [person.id, person.name]));
    const who = (by) => (!by ? { by: 'shop' } : String(by) === String(customerId) ? { by: 'customer' } : { by: 'staff', byName: names[String(by)] ?? null });

    return [
      ...steps.map(({ order, number, step }) => ({ type: 'order', at: step.at, order: String(order), number, status: step.status, note: step.note ?? null, ...who(step.by) })),
      ...notes.items.map((note) => ({ type: 'note', at: note.createdAt, note: note.text, pinned: note.pinned, by: 'staff', byName: note.authorName })),
      ...messages.items.map((m) => ({ type: 'message', at: m.createdAt, text: m.text, conversation: String(m.conversation), by: m.author.type, byName: m.author.name })),
    ]
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .slice(0, limit);
  }

  // The sums for one customer's orders. Used by both the list and the card, so they always agree.
  static #statsGroup() {
    return {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        // Money kept: paid orders less what was given back (a fully refunded order adds 0).
        spentCents: { $sum: { $cond: [{ $in: ['$status', PAID_STATUSES] }, { $subtract: ['$totalCents', { $ifNull: ['$refundedCents', 0] }] }, 0] } },
        lastOrderAt: { $max: '$createdAt' },
        // For the card (the list shows only the three above).
        // paidCents - refundedCents = spentCents always: refunded orders count as paid here.
        paidOrders: { $sum: { $cond: [{ $in: ['$status', PAID_STATUSES] }, 1, 0] } },
        paidCents: { $sum: { $cond: [{ $in: ['$status', PAID_STATUSES] }, '$totalCents', 0] } },
        refundedCents: { $sum: { $ifNull: ['$refundedCents', 0] } },
        firstOrderAt: { $min: '$createdAt' },
      },
    };
  }

  static #noStats() {
    return { orders: 0, spentCents: 0, lastOrderAt: null, paidOrders: 0, paidCents: 0, refundedCents: 0, firstOrderAt: null };
  }
}
