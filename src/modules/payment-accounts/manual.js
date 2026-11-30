import { PaymentAccount } from './model.js';

// Money an admin records by hand (a bank transfer, cash on delivery). data: {}.
// It exists so that every transaction has an account, whatever way the money came.
export class ManualPaymentAccount extends PaymentAccount {
  static provider = 'manual';
}
