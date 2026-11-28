import Stripe from 'stripe';
import { config } from '../config.js';
import { badRequest, serviceUnavailable } from './errors.js';
import { settings } from '../modules/settings/model.js';

// The one Stripe client of the app. Made on first use, so a server without STRIPE_SECRET_KEY still
// starts (it just cannot take card payments: 503). Tests put a fake one in stripeGateway.client.
export const stripeGateway = {
  client: null,

  get() {
    if (this.client) return this.client;
    if (!config.STRIPE_SECRET_KEY) throw serviceUnavailable(settings.message('paymentsNotSetUp'));
    this.client = new Stripe(config.STRIPE_SECRET_KEY, {
      maxNetworkRetries: 2, // Stripe's own advice: safe, because it sends an idempotency key with each retry
      timeout: 20_000,
      appInfo: { name: 'copper-bean-coffee' },
    });
    return this.client;
  },
};

// Proves a webhook comes from Stripe: Stripe signs the exact bytes of the body with our webhook
// secret, so the check needs the raw body (app.js keeps it for this path) and refuses anything
// changed on the way, or sent by somebody else. The signature also holds a time, so an old
// captured request cannot be replayed (Stripe's default tolerance: 5 minutes).
export function verifyStripeWebhook(rawBody, signature) {
  if (!config.STRIPE_WEBHOOK_SECRET) throw serviceUnavailable(settings.message('paymentsNotSetUp'));
  if (!rawBody || !signature) throw badRequest(settings.message('webhookSignatureInvalid'));
  try {
    return Stripe.webhooks.constructEvent(rawBody, signature, config.STRIPE_WEBHOOK_SECRET);
  } catch {
    throw badRequest(settings.message('webhookSignatureInvalid'));
  }
}
