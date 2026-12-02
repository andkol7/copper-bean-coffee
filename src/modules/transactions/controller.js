import { BaseController } from '../../lib/BaseController.js';
import { unauthorized } from '../../lib/errors.js';
import { ORDER_TOKEN_HEADER } from '../orders/controller.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { StripePayment, Transaction } from './index.js';

// POST /api/v1/payments: the Stripe work is in StripePayment.create. A guest pays with the order's
// guest token (the header the order page sends); a logged-in customer pays for their own order.
class PaymentsController extends BaseController {
  async create(req, res) {
    const token = req.get(ORDER_TOKEN_HEADER);
    const guestOrder = token ? await Order.findForGuest(req.valid.body.orderId, token) : null;
    if (!guestOrder && !req.user) throw unauthorized(settings.message('authRequired'));
    res.status(201).json(await new StripePayment(req.valid.body).create({ actor: req.user, guestOrder }));
  }
}
export const payments = new PaymentsController(StripePayment);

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
