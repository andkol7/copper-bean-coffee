import { expect } from 'chai';
import mongoose from 'mongoose';
import { migrate } from '../scripts/migrate.js';
import { AddressCollection } from '../src/modules/addresses/schema.js';
import { ConversationCollection } from '../src/modules/conversations/schema.js';
import { OrderCollection } from '../src/modules/orders/schema.js';
import { PaymentAccountCollection } from '../src/modules/payment-accounts/schema.js';
import { ManualPayment, StripePayment, Transaction } from '../src/modules/transactions/index.js';
import { TransactionCollection } from '../src/modules/transactions/schema.js';
import { UserCollection } from '../src/modules/users/schema.js';
import { startDb, stopDb } from './helpers/db.js';

describe('npm run migrate', () => {
  before(startDb);
  after(stopDb);
  afterEach(() => Promise.all([PaymentAccountCollection, TransactionCollection, OrderCollection, UserCollection, ConversationCollection, AddressCollection].map((c) => c.deleteMany({}))));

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

    expect(await migrate()).to.include({ 'transaction-provider': '3 transactions', 'payment-account-provider': '2 payment accounts', 'refund-reason': '0 refunds' });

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

    expect(await migrate()).to.include({ 'transaction-provider': '0 transactions', 'payment-account-provider': '0 payment accounts', 'refund-reason': '0 refunds' });
  });

  it('old guest orders get their customer: a guest user per email, or the account that has it', async () => {
    const orders = OrderCollection.collection;
    await OrderCollection.init();
    await orders.createIndex({ 'guest.email': 1 }, { partialFilterExpression: { 'guest.email': { $type: 'string' } } });
    const account = await UserCollection.create({ email: 'ann@example.com', name: 'Ann', passwordHash: 'x' });
    const old = (email, name, number) => ({ number, guest: { email, name }, items: [], totalCents: 100, status: 'paid', createdAt: new Date(`2026-12-0${number.slice(-1)}`) });
    const { insertedIds } = await orders.insertMany([old('jim@example.com', 'Jim', 'CB-1'), old('jim@example.com', 'Jim Green', 'CB-2'), old('ann@example.com', 'Ann G', 'CB-3')]);
    await TransactionCollection.collection.insertOne({ order: insertedIds[0], type: 'payment', provider: 'stripe', status: 'succeeded', amountCents: 100 });

    expect(await migrate()).to.include({ 'guest-users': '3 guest orders, 2 users' });
    const jim = await UserCollection.findOne({ email: 'jim@example.com' }).lean();
    expect(jim).to.include({ name: 'Jim', role: 'customer', guest: true }); // the first order's name
    const migrated = await orders.find({}).sort({ number: 1 }).toArray();
    expect(migrated.map((o) => String(o.customer))).to.deep.equal([String(jim._id), String(jim._id), account.id]);
    expect(migrated.every((o) => o.guest === undefined)).to.equal(true);
    expect(String((await TransactionCollection.collection.findOne({})).customer)).to.equal(String(jim._id));
    expect((await orders.indexes()).map((index) => index.name)).to.not.include('guest.email_1');

    expect(await migrate()).to.include({ 'guest-users': '0 guest orders, 0 users' });
  });

  it('old conversations become website ones; the old one-per-customer index goes, so a customer can also talk in Telegram', async () => {
    const conversations = ConversationCollection.collection;
    await ConversationCollection.init();
    await conversations.dropIndexes();
    await conversations.createIndex({ customer: 1 }, { unique: true }); // the index of the first version
    const customer = new mongoose.Types.ObjectId();
    await conversations.insertOne({ customer, status: 'open', unreadByCustomer: 0, unreadByStaff: 1 });

    expect((await migrate())['conversation-channels']).to.equal('1 conversations');
    expect(await conversations.findOne({ customer })).to.include({ channel: 'site' });
    const names = (await conversations.indexes()).map((index) => index.name);
    expect(names).to.include('site_customer').and.not.include('customer_1');
    // A Telegram conversation of the same customer is allowed now; a second website one is not.
    await ConversationCollection.create({ channel: 'telegram', customer, telegramChat: new mongoose.Types.ObjectId() });
    let error;
    await ConversationCollection.create({ channel: 'site', customer }).catch((err) => (error = err));
    expect(error?.code).to.equal(11000);
    expect((await migrate())['conversation-channels']).to.equal('0 conversations');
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

  it('guest-addresses: a customer made by a guest checkout gets the address of their latest order', async () => {
    const at = (iso) => new Date(iso);
    const address = (line1) => ({ name: 'Paul Green', phone: '+380503333333', line1, city: 'Odessa', postalCode: '12345', country: 'UA' });
    const { insertedIds: users } = await UserCollection.collection.insertMany([
      { email: 'paul@example.com', name: 'Paul Green', role: 'customer', deletedAt: null, createdAt: at('2026-12-08T19:52:55.434Z'), emailVerifiedAt: at('2026-12-08T19:59:05Z') }, // was a guest
      { email: 'reg@example.com', name: 'Reg', role: 'customer', deletedAt: null, createdAt: at('2026-12-01T10:00:00Z') }, // registered, deleted their address later
      { email: 'kept@example.com', name: 'Kept', role: 'customer', deletedAt: null, createdAt: at('2026-12-02T10:00:00Z') }, // a guest who has an address already
    ]);
    const order = (customer, createdAt, line1) => ({ number: `CB-${line1}`, customer, createdAt: at(createdAt), shippingAddress: address(line1) });
    await OrderCollection.collection.insertMany([
      order(users[0], '2026-12-08T19:52:55.587Z', 'White Street, 5'),
      order(users[0], '2026-12-10T08:00:00Z', 'Black Street, 7'),
      order(users[1], '2026-12-01T10:05:00Z', 'Reg Street, 1'),
      order(users[2], '2026-12-02T10:00:00.100Z', 'Kept Street, 2'),
    ]);
    await AddressCollection.collection.insertOne({ user: users[2], ...address('Kept Street, 2') });

    expect((await migrate())['guest-addresses']).to.equal('1 addresses');
    const pauls = await AddressCollection.find({ user: users[0] }).lean();
    expect(pauls.map((a) => a.line1)).to.deep.equal(['Black Street, 7']); // the latest order's
    expect(await AddressCollection.countDocuments({ user: users[1] })).to.equal(0);
    expect(await AddressCollection.countDocuments({ user: users[2] })).to.equal(1);
    expect((await migrate())['guest-addresses']).to.equal('0 addresses'); // running again changes nothing
  });
});
