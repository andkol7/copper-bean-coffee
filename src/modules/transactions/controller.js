import { BaseController } from '../../lib/BaseController.js';
import { Payment, Transaction } from './model.js';

// POST /api/v1/payments: a standard create, the Stripe work is in Payment.create.
export const payments = new BaseController(Payment);

// GET /api/v1/transactions: an order's payments and refunds.
export const transactions = new BaseController(Transaction);
