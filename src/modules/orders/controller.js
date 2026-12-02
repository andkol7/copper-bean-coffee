import { BaseController } from '../../lib/BaseController.js';
import { unauthorized } from '../../lib/errors.js';
import { settings } from '../settings/model.js';
import { Order } from './model.js';

// The guest link's token travels in this header (the page takes it from after the # in its URL),
// never in the query string, so it does not end up in request logs.
export const ORDER_TOKEN_HEADER = 'x-order-token';

// Standard handlers: create places an order, update changes its status (the rules are in the
// model). The only HTTP detail is who may see which order: with a guest token, the order of that
// link; otherwise the logged-in user's own (staff: any). The guest link only shows the order
// (and pays for it, in payments): changing a status always needs a login.
class OrdersController extends BaseController {
  async findRecord(req) {
    const token = req.get(ORDER_TOKEN_HEADER);
    if (token && req.method === 'GET') return this.Model.findForGuest(req.params.id, token);
    if (!req.user) throw unauthorized(settings.message('authRequired'));
    return this.Model.findFor(req.params.id, req.user);
  }
}

export const orders = new OrdersController(Order);
