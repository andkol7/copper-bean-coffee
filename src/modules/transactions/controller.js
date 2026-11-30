import { BaseController } from '../../lib/BaseController.js';
import { ManualPayment } from './manual-payment.js';
import { Transaction } from './model.js';
import { StripePayment } from './stripe-payment.js';

// Every provider's class is imported here, so a payment read from the database always comes back
// as its provider's class (Transaction.register).
void ManualPayment;

// POST /api/v1/payments: a standard create, the Stripe work is in StripePayment.create.
export const payments = new BaseController(StripePayment);

// GET /api/v1/transactions: an order's payments and refunds.
export const transactions = new BaseController(Transaction);

// POST /api/v1/refunds: not a create of a record from the body, but an action on a payment:
// whichever provider took the money gives it back (payment.refund).
class RefundsController extends BaseController {
  async create(req, res) {
    const { paymentId, amountCents, reason } = req.valid.body;
    const payment = await Transaction.findPayment(paymentId);
    res.status(201).json(await payment.refund({ amountCents, reason, actor: req.user }));
  }
}
export const refunds = new RefundsController(Transaction);
