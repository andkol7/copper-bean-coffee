import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { config } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
import { ConversationCollection } from '../src/modules/conversations/schema.js';
import { HourlyStat } from '../src/modules/hourly-stats/model.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';

// `npm run migrate`: brings data saved by an older version of the code up to date, in the database
// in config.MONGODB_URI. Every step only touches what is still old, so running it again is harmless.
// A new step goes at the end of MIGRATIONS; old steps stay, for databases that missed them.

export const MIGRATIONS = {
  // 2026-11-30: a transaction got `provider` (the class that handles it: stripe or manual). Older
  // transactions take it from their payment account's type.
  'transaction-provider': async () => {
    let changed = 0;
    // (Read from the raw collection: the account's field is `provider` after the step below, `type` before.)
    for (const account of await PaymentAccountCollection.collection.find({}).toArray()) {
      const result = await TransactionCollection.updateMany(
        { paymentAccount: account._id, provider: { $exists: false } },
        { $set: { provider: account.provider ?? account.type } },
      );
      changed += result.modifiedCount;
    }
    return `${changed} transactions`;
  },

  // 2026-11-30: a payment account's `type` is now `provider`, the same word as on transactions.
  // The old unique index { customer, type } goes first: with `type` gone from two accounts of one
  // customer it would see two equal (empty) keys and refuse the change.
  'payment-account-provider': async () => {
    const accounts = PaymentAccountCollection.collection;
    const indexes = await accounts.indexes().catch(() => []);
    if (indexes.some((index) => index.name === 'customer_1_type_1')) await accounts.dropIndex('customer_1_type_1');
    const result = await accounts.updateMany({ type: { $exists: true }, provider: { $exists: false } }, { $rename: { type: 'provider' } });
    await PaymentAccountCollection.createIndexes(); // the new { customer, provider } index
    return `${result.modifiedCount} payment accounts`;
  },

  // 2026-11-30: a refund's reason for the customer moved from `note` (now for staff only) to
  // `reason`. Refunds an admin made kept their reason in note; ones made in the Stripe Dashboard
  // (no createdBy) keep their staff note.
  'refund-reason': async () => {
    const result = await TransactionCollection.updateMany(
      { type: 'refund', createdBy: { $exists: true }, reason: { $exists: false }, note: { $type: 'string' } },
      [{ $set: { reason: '$note' } }, { $unset: 'note' }],
    );
    return `${result.modifiedCount} refunds`;
  },

  // 2026-12-05: a guest checkout no longer leaves an order without a customer: the order belongs to
  // the user of the typed email, a guest user (no password) if there is no account. Older guest
  // orders kept { guest: { email, name } } and no customer: each email gets its user (the existing
  // account if there is one, the same way new orders do), and the orders and their payments point
  // at it. (Raw collections: the Order schema no longer has `guest`.)
  'guest-users': async () => {
    const orders = OrderCollection.collection;
    const old = await orders.find({ customer: null, 'guest.email': { $type: 'string' } }).sort({ createdAt: 1 }).toArray();
    const users = {};
    for (const order of old) {
      const { email, name } = order.guest;
      users[email] ??= await UserCollection.collection.findOneAndUpdate(
        { email },
        { $setOnInsert: { email, name, role: 'customer', guest: true, deletedAt: null, createdAt: order.createdAt, updatedAt: new Date() } },
        { upsert: true, returnDocument: 'after' },
      );
      await orders.updateOne({ _id: order._id }, { $set: { customer: users[email]._id }, $unset: { guest: 1 } });
      await TransactionCollection.updateMany({ order: order._id, customer: null }, { $set: { customer: users[email]._id } });
    }
    const indexes = await orders.indexes().catch(() => []);
    if (indexes.some((index) => index.name === 'guest.email_1')) await orders.dropIndex('guest.email_1');
    return `${old.length} guest orders, ${Object.keys(users).length} users`;
  },

  // 2026-12-08: a succeeded transaction got settledAt (when the money moved), for sales reports.
  // Older ones take the time of their last change, which for them was the moment they succeeded.
  'transaction-settled-at': async () => {
    const result = await TransactionCollection.updateMany({ status: 'succeeded', settledAt: { $exists: false } }, [{ $set: { settledAt: '$updatedAt' } }]);
    return `${result.modifiedCount} transactions`;
  },

  // 2026-12-08: sales snapshots are one record per UTC hour now (module hourly-stats). The first
  // version kept one per Kyiv day in dailystats; that collection goes, the hours are counted again
  // by the job or by the first report that needs them.
  'drop-daily-stats': async () => {
    const found = await mongoose.connection.db.listCollections({ name: 'dailystats' }).toArray();
    if (found.length === 0) return 'nothing to drop';
    await mongoose.connection.db.dropCollection('dailystats');
    return 'dailystats dropped';
  },

  // 2026-12-08: sales numbers are added to the record of the hour as things happen. Everything
  // before that is counted once from the data. Safe to run again: it rebuilds the finished hours
  // from the data, the same as npm run stats:recount.
  'hourly-stats-from-history': async () => {
    const first = await HourlyStat.firstEvent();
    return `${first ? await HourlyStat.recount(first) : 0} hours with sales numbers`;
  },

  // 2026-12-12: conversations have a channel (site or telegram): a customer has one website
  // conversation and a conversation per Telegram chat. The old ones are website conversations.
  // The old index allowed one conversation per customer in all; it goes, and the new ones (one
  // website conversation per customer, one per chat) are built.
  'conversation-channels': async () => {
    const conversations = ConversationCollection.collection;
    const indexes = await conversations.indexes().catch(() => []);
    if (indexes.some((index) => index.name === 'customer_1' && index.unique)) await conversations.dropIndex('customer_1');
    const result = await conversations.updateMany({ channel: { $exists: false } }, { $set: { channel: 'site' } });
    await ConversationCollection.createIndexes();
    return `${result.modifiedCount} conversations`;
  },

  // 2026-12-19: a guest checkout now keeps the typed address as the guest's saved address. Older
  // guests (also the ones who have logged in since) have it only in their orders: each gets the
  // address of their latest order. A guest user is told apart by being created by the checkout
  // itself, within a minute before their first order (an account registers, saves an address, then
  // orders). Only customers with no saved address: one who deleted theirs is never given one back
  // unless they were a guest who never had one.
  'guest-addresses': async () => {
    const byCustomer = await OrderCollection.aggregate([
      { $sort: { createdAt: 1 } },
      { $group: { _id: '$customer', firstAt: { $first: '$createdAt' }, address: { $last: '$shippingAddress' } } },
    ]);
    let added = 0;
    for (const { _id, firstAt, address } of byCustomer) {
      const user = await UserCollection.collection.findOne({ _id, role: 'customer', deletedAt: null });
      if (!user || user.createdAt > firstAt || firstAt - user.createdAt > 60_000) continue;
      if (!address || (await AddressCollection.exists({ user: _id }))) continue;
      const { name, phone, line1, line2, city, postalCode, country } = address;
      await AddressCollection.create({ user: _id, name, phone, line1, ...(line2 && { line2 }), city, postalCode, country });
      added++;
    }
    return `${added} addresses`;
  },
};

export async function migrate() {
  const done = {};
  for (const [name, step] of Object.entries(MIGRATIONS)) done[name] = await step();
  return done;
}

async function main() {
  const db = await connectDb(config.MONGODB_URI);
  console.log(`Migrating database "${db.name}"`);
  try {
    for (const [name, result] of Object.entries(await migrate())) console.log(`  ${name}: ${result}`);
  } finally {
    await disconnectDb();
  }
}

// Runs only when started as `node scripts/migrate.js`, not when a test imports migrate().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
