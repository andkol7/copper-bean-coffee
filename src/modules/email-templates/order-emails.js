import { formatMoney } from '../../lib/template.js';
import { Order } from '../orders/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { EmailTemplate } from './model.js';

// The emails a customer gets about their order. The order only says what happened (events in
// src/listeners.js); this decides which email it is and what it says. An email that cannot be
// sent never undoes or breaks the order: the failure is logged and the order goes on.
export class OrderEmails {
  // order.created
  static async created({ order }) {
    await OrderEmails.#send(order, 'order.created', { payWithinMinutes: settings.orders.unpaidExpireMinutes });
  }

  // order.status-changed: paid, shipped and cancelled have an email (completed and refunded do not:
  // a refund has its own, below). For a cancel, say why: the note given, else who did it.
  static async statusChanged({ order, to, actor, note }) {
    const key = { paid: 'order.paid', shipped: 'order.shipped', cancelled: 'order.cancelled' }[to];
    if (!key) return;
    const byCustomer = actor && String(actor.id) === String(order.customer);
    const reason = note || settings.message(byCustomer ? 'cancelledByCustomer' : 'cancelledByShop');
    await OrderEmails.#send(order, key, { reason });
  }

  // order.refunded: all of it or a part.
  static async refunded({ order, amountCents, reason }) {
    await OrderEmails.#send(order, 'order.refunded', {
      amount: formatMoney(amountCents),
      refundedTotal: formatMoney(order.refundedCents),
      reason: reason || settings.message('refundNoReason'),
    });
  }

  // A failure is logged here with the email and the order, which says more than the event's log line.
  static async #send(order, key, extra) {
    try {
      const to = await User.findById(order.customer, { required: false });
      if (!to || to.deletedAt) return; // a wiped account has no address to write to
      await EmailTemplate.send(key, { to: to.email, vars: { name: to.name, ...OrderEmails.#vars(order, to), ...extra } });
    } catch (err) {
      console.error(`Email ${key} for order ${order.number} was not sent: ${err.message}`);
    }
  }

  // What the order emails can say (the list an admin sees is in SYSTEM_TEMPLATES).
  static #vars(order, to) {
    const a = order.shippingAddress;
    return {
      number: order.number,
      items: order.items.map((item) => `${item.quantity} × ${item.name}  ${formatMoney(item.unitPriceCents * item.quantity)}`).join('\n'),
      subtotal: formatMoney(order.subtotalCents),
      shippingName: order.shipping.name,
      shippingPrice: order.shipping.priceCents ? formatMoney(order.shipping.priceCents) : 'free',
      total: formatMoney(order.totalCents),
      address: [a.name, a.line1, a.line2, `${a.postalCode} ${a.city}, ${a.country}`, a.phone].filter(Boolean).join('\n'),
      // A guest cannot log in: their link carries the order's guest token.
      orderUrl: to.guest ? settings.link('guestOrder', { orderId: order.id, token: Order.guestToken(order.id) }) : settings.link('order', { orderId: order.id }),
    };
  }
}
