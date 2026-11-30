import { expect } from 'chai';
import mongoose from 'mongoose';
import { migrate } from '../scripts/migrate.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ManualPayment } from '../src/modules/transactions/manual-payment.js';
import { Transaction } from '../src/modules/transactions/model.js';
import { StripePayment } from '../src/modules/transactions/stripe-payment.js';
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

  it("gives old transactions their account's provider, so they load as the right class", async () => {
    const customer = new mongoose.Types.ObjectId();
    const stripe = await PaymentAccountCollection.create({ customer, type: 'stripe', data: { stripeCustomerId: 'cus_1', cards: [] } });
    const manual = await PaymentAccountCollection.create({ customer, type: 'manual' });
    const byCard = await oldTransaction(stripe, { details: { checkoutSessionId: 'cs_1' } });
    const byHand = await oldTransaction(manual);
    const refund = await oldTransaction(stripe, { type: 'refund', payment: byCard });

    expect(await migrate()).to.deep.equal({ 'transaction-provider': '3 transactions' });
    expect(await Transaction.findById(byCard)).to.be.instanceOf(StripePayment);
    expect(await Transaction.findById(byHand)).to.be.instanceOf(ManualPayment);
    const loadedRefund = await Transaction.findById(refund);
    expect(loadedRefund.provider).to.equal('stripe');
    expect(loadedRefund).not.to.be.instanceOf(StripePayment); // a refund stays a plain Transaction

    expect(await migrate()).to.deep.equal({ 'transaction-provider': '0 transactions' }); // again: nothing left to do
  });
});
