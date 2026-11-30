import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES } from './schema.js';

// POST /api/v1/payments: which order to pay. The amount is never sent: it is the order's total.
// successUrl / cancelUrl: where Stripe sends the customer back; optional, must be on the shop's website.
const returnUrl = z.url({ protocol: /^https?$/ }).max(500);
export const paymentCreate = z.object({ orderId: objectId, successUrl: returnUrl.optional(), cancelUrl: returnUrl.optional() });

// GET /api/v1/transactions
export const transactionListQuery = z.object({
  order: objectId.optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  status: z.enum(TRANSACTION_STATUSES).optional(),
});

// POST /api/v1/refunds (admin): which payment, how much (no amount = everything left), and why.
export const refundCreate = z.object({
  paymentId: objectId,
  amountCents: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(300).optional(),
});
