import { BaseModel } from '../../lib/BaseModel.js';
import { Payment } from '../transactions/model.js';
import { StripeEventCollection } from './schema.js';

const KEEP_DAYS = 30;

// What Stripe tells us through its webhook. The signature has been checked by then (controller.js);
// here each event is handed to the transaction it is about.
export class StripeEvent extends BaseModel {
  static schema = StripeEventCollection;

  // Handles one event and returns what it came to. Safe to call twice with the same event: a
  // known event is skipped, and every change it makes is atomic and happens at most once anyway
  // (a payment goes from pending to succeeded once), so even two copies arriving together are fine.
  static async handle(event) {
    if (await this.findOne({ _id: event.id }, { required: false })) return 'duplicate';

    const session = event.data.object;
    let outcome;
    switch (event.type) {
      case 'checkout.session.completed': // a card: paid now (payment_status "paid")
      case 'checkout.session.async_payment_succeeded': // a slower method (bank debit...) paid later
        outcome = await Payment.settleCheckout(session);
        break;
      case 'checkout.session.async_payment_failed':
        outcome = await Payment.closeCheckout(session, 'failed');
        break;
      case 'checkout.session.expired':
        outcome = await Payment.closeCheckout(session, 'expired');
        break;
      default:
        outcome = 'ignored'; // not one we act on (refunds come in the next step)
    }

    // Written after the handling: if handling failed, Stripe gets an error and sends the event
    // again later, and it is not wrongly marked as done.
    await this.schema
      .create({ _id: event.id, type: event.type, outcome, expiresAt: new Date(Date.now() + KEEP_DAYS * 24 * 60 * 60_000) })
      .catch((err) => {
        if (err.code !== 11000) throw err; // the same event handled in parallel: fine
      });
    return outcome;
  }
}
