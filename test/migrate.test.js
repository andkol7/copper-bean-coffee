import { expect } from 'chai';
import mongoose from 'mongoose';
import { migrate } from '../scripts/migrate.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ManualPayment, StripePayment, Transaction } from '../src/modules/transactions/index.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { startDb, stopDb } from './helpers/db.js';

describe('npm run migrate', () => {
  before(startDb);
  after(stopDb);
  afterEach(() => Promise.all([PaymentAccountCollection.deleteMany({}), TransactionCollection.deleteMany({})]));

  // A transaction as the code before `provider` saved it (written past Mongoose's checks).
  async function oldTransaction(account, fields = {}) {
    const { insertedId } = await TransactionCollection.collection.insertOne({
      order: new mongoose.Types.ObjectId(),
      customer: account.customer,
      paymentAccount: account._id,
      type: 'payment',
      status: 'succeeded',
      amountCents: 1000,
      currency: 'usd',
      refundedCents: 0,
      details: {},
      ...fields,
    });
    return insertedId;
  }

  // Payment accounts as the code before the rename saved them: `type`, and the old unique index.
  async function oldAccounts(customer) {
    const accounts = PaymentAccountCollection.collection;
    await PaymentAccountCollection.init(); // Mongoose builds the new indexes in the background: let it finish first
    await accounts.dropIndexes();
    await accounts.createIndex({ customer: 1, type: 1 }, { unique: true });
    await accounts.insertMany([
      { customer, type: 'stripe', data: { stripeCustomerId: 'cus_1', cards: [] } },
      { customer, type: 'manual', data: {} },
    ]);
    return {
      stripe: await accounts.findOne({ type: 'stripe' }),
      manual: await accounts.findOne({ type: 'manual' }),
    };
  }

  it('brings old payment accounts and transactions up to date, and a second run changes nothing', async () => {
    const customer = new mongoose.Types.ObjectId();
    const { stripe, manual } = await oldAccounts(customer); // one customer with both: the old index would block the rename
    const byCard = await oldTransaction(stripe, { details: { checkoutSessionId: 'cs_1' } });
    const byHand = await oldTransaction(manual);
    const refund = await oldTransaction(stripe, { type: 'refund', payment: byCard });

    expect(await migrate()).to.deep.equal({ 'transaction-provider': '3 transactions', 'payment-account-provider': '2 payment accounts', 'refund-reason': '0 refunds' });

    // Transactions load as their provider's class; a refund stays a plain Transaction.
    expect(await Transaction.findById(byCard)).to.be.instanceOf(StripePayment);
    expect(await Transaction.findById(byHand)).to.be.instanceOf(ManualPayment);
    const loadedRefund = await Transaction.findById(refund);
    expect(loadedRefund.provider).to.equal('stripe');
    expect(loadedRefund).not.to.be.instanceOf(StripePayment);

    // Accounts: provider instead of type, the new index instead of the old one.
    const accounts = await PaymentAccountCollection.collection.find({}).toArray();
    expect(accounts.map((a) => a.provider).sort()).to.deep.equal(['manual', 'stripe']);
    expect(accounts.every((a) => a.type === undefined)).to.equal(true);
    const indexNames = (await PaymentAccountCollection.collection.indexes()).map((index) => index.name);
    expect(indexNames).to.include('customer_1_provider_1').and.not.include('customer_1_type_1');

    expect(await migrate()).to.deep.equal({ 'transaction-provider': '0 transactions', 'payment-account-provider': '0 payment accounts', 'refund-reason': '0 refunds' });
  });

  it('a payment whose provider has no class is an error when read, not a record that half works', async () => {
    const { insertedId } = await TransactionCollection.collection.insertOne({ type: 'payment', status: 'succeeded', amountCents: 100 });
    let error;
    try {
      await Transaction.findById(insertedId);
    } catch (err) {
      error = err;
    }
    expect(error?.message).to.include('no class for provider');
  });
});
