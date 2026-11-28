import { BaseController } from '../../lib/BaseController.js';
import { verifyStripeWebhook } from '../../lib/stripe.js';
import { StripeEvent } from './model.js';

// POST /api/v1/stripe/webhook: Stripe's events. Not a standard create: the request is proven by
// Stripe's signature over the raw body (no login), which is an HTTP matter, so it is checked here.
class StripeEventsController extends BaseController {
  async receive(req, res) {
    const event = verifyStripeWebhook(req.rawBody, req.get('stripe-signature')); // 400 when forged
    const outcome = await StripeEvent.handle(event);
    // Any 2xx tells Stripe it arrived. An error (5xx) makes Stripe send it again, for days.
    res.json({ received: true, outcome });
  }
}

export const stripeEvents = new StripeEventsController(StripeEvent);
