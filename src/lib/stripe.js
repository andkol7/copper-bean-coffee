import Stripe from 'stripe';
import { config } from '../config.js';
import { serviceUnavailable } from './errors.js';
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
