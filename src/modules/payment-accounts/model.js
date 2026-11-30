import { BaseModel } from '../../lib/BaseModel.js';
import { PaymentAccountCollection } from './schema.js';

// A customer's account with one payment provider (see schema.js): who pays and with what, kept
// between payments. Each provider is a class of its own file:
//   stripe.js  StripePaymentAccount  the customer on Stripe's side and their saved cards
//   manual.js  ManualPaymentAccount  money an admin records by hand, nothing to keep
// One payment itself (a Stripe page, a refund) is a transaction: see transactions/.
export class PaymentAccount extends BaseModel {
  static schema = PaymentAccountCollection;
  static required = ['customer', 'provider'];

  // The customer's account with this class's provider, created on first use. Atomic (upsert), so two
  // requests at the same moment end up with one account.
  static async forCustomer(user, initialData = {}) {
    return this.updateOne(
      { customer: user.id, provider: this.provider },
      { $setOnInsert: { customer: user.id, provider: this.provider, data: initialData } },
      { upsert: true },
    );
  }
}
