import { pathToFileURL } from 'node:url';
import { config } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';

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
