import { events } from '../../lib/events.js';
import { ManualPaymentAccount } from '../payment-accounts/manual.js';
import { Transaction } from './model.js';

// Money an admin records by hand (PATCH /orders/:id { status: 'paid' }): cash, a bank transfer.
// It goes through the customer's manual payment account and is done at once.
export class ManualPayment extends Transaction {
  static provider = 'manual';

  static async record(order, { actor, note } = {}) {
    const account = await ManualPaymentAccount.forCustomer({ id: order.customer });
    const payment = await new ManualPayment({
      order: order.id,
      customer: order.customer,
      paymentAccount: account.id,
      provider: ManualPayment.provider,
      type: 'payment',
      status: 'succeeded',
      settledAt: new Date(),
      amountCents: order.totalCents,
      currency: order.currency,
      createdBy: actor?.id,
      note,
      details: {},
    }).create();
    await events.emit('payment.succeeded', { payment, order });
    return payment;
  }

  // The admin gives the money back themselves (cash, a transfer) and records it here: done at once.
  async sendRefund() {
    return { status: 'succeeded' };
  }
}

Transaction.register(ManualPayment);
