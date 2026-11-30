// The module's door: import transactions from here, never from the provider files one by one.
// Loading every provider's file registers its class (Transaction.register), so a payment read
// from the database can always become its provider's class. A new provider is added here too.
export { Transaction } from './model.js';
export { StripePayment } from './stripe-payment.js';
export { ManualPayment } from './manual-payment.js';
