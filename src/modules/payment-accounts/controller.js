import { BaseController } from '../../lib/BaseController.js';
import { StripePaymentAccount } from './stripe.js';

// The logged-in user's saved cards. Not a list of records (they live inside the payment account),
// so these are two plain methods instead of the standard list and remove.
class CardsController extends BaseController {
  async myCards(req, res) {
    res.json({ items: await this.Model.cardsOf(req.user) });
  }

  async forgetCard(req, res) {
    await this.Model.forgetCard(req.user, req.valid.params.id);
    res.status(204).end();
  }
}

export const cards = new CardsController(StripePaymentAccount);
