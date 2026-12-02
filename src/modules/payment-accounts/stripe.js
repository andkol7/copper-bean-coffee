import { notFound, serviceUnavailable } from '../../lib/errors.js';
import { stripeGateway } from '../../lib/stripe.js';
import { settings } from '../settings/model.js';
import { PaymentAccount } from './model.js';

// The customer on Stripe's side and the cards they saved there. data: { stripeCustomerId, cards: [...] }.
// Card numbers never reach this server: Stripe keeps them, we keep ids and the last 4 digits.
export class StripePaymentAccount extends PaymentAccount {
  static provider = 'stripe';

  // The account, with a Customer on Stripe's side behind it (made once, on the first payment).
  static async forCustomer(user) {
    const existing = await this.findOne({ customer: user.id, provider: 'stripe' }, { required: false });
    if (existing?.data.stripeCustomerId) return existing;

    // The idempotency key makes a second, parallel call get the SAME Stripe customer back,
    // instead of a duplicate one on Stripe's side.
    const customer = await stripeGateway.get().customers.create(
      { email: user.email, name: user.name, metadata: { userId: user.id } },
      { idempotencyKey: `customer-${user.id}` },
    );
    const account = await super.forCustomer(user, { stripeCustomerId: customer.id, cards: [] });
    if (!account.data.stripeCustomerId) await account.update({ data: { ...account.data, stripeCustomerId: customer.id, cards: account.data.cards ?? [] } });
    return account;
  }

  get stripeCustomerId() {
    return this.data.stripeCustomerId;
  }

  // Stripe fills its payment page from its customer: name, phone and billing address. They start
  // as the order's delivery address (the customer can change them there, if the card's differs).
  async prefill(address) {
    await stripeGateway.get().customers.update(this.stripeCustomerId, {
      name: address.name,
      phone: address.phone,
      address: { line1: address.line1, line2: address.line2 ?? '', city: address.city, postal_code: address.postalCode, country: address.country },
    });
  }

  // GET /api/v1/cards: the user's saved cards, as the shop keeps them (brand, last 4, expiry).
  // Nobody has any until they tick "save" on Stripe's payment page.
  static async cardsOf(user) {
    const account = await this.findOne({ customer: user.id, provider: 'stripe' }, { required: false });
    return account?.data.cards ?? [];
  }

  // DELETE /api/v1/cards/:id: forgets a saved card here and on Stripe (detached from the customer,
  // so Stripe's page stops offering it). A card Stripe no longer has is just forgotten here.
  static async forgetCard(user, cardId) {
    const account = await this.findOne({ customer: user.id, provider: 'stripe', 'data.cards.id': cardId }, { required: false });
    if (!account) throw notFound('Card');
    try {
      await stripeGateway.get().paymentMethods.detach(cardId);
    } catch (err) {
      const gone = err.code === 'resource_missing' || /not attached/i.test(err.message ?? '');
      if (!gone) {
        if (err.status === 503) throw err; // ours: payments are not set up
        console.error(`Stripe could not detach card ${cardId}: ${err.message}`);
        throw serviceUnavailable(settings.message('paymentProviderFailed'));
      }
    }
    await StripePaymentAccount.updateOne({ _id: account.id }, { $pull: { 'data.cards': { id: cardId } } });
  }

  // Adds a saved card to the account, once (atomic: two payments at once cannot add it twice).
  async rememberCard({ paymentMethodId, card }) {
    if (!paymentMethodId || !card) return;
    await StripePaymentAccount.updateOne(
      { _id: this.id, 'data.cards.id': { $ne: paymentMethodId } },
      { $push: { 'data.cards': { id: paymentMethodId, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } } },
      { required: false },
    );
  }
}
