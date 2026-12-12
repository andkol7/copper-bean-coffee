import { formatMoney } from '../../lib/template.js';
import { settings } from '../settings/model.js';

// How the bot shows orders: plain text (no Markdown, so names with * or _ need no escaping) and
// buttons. Dates are in UTC and say so: the bot does not know the person's time zone.

const say = (name, vars) => settings.botText(name, vars);

const STATUS_TEXTS = {
  pending_payment: 'statusPendingPayment',
  paid: 'statusPaid',
  shipped: 'statusShipped',
  completed: 'statusCompleted',
  cancelled: 'statusCancelled',
  refunded: 'statusRefunded',
};

export const statusText = (status) => (STATUS_TEXTS[status] ? say(STATUS_TEXTS[status]) : status);

const UTC = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
export const utcDate = (date) => `${UTC.format(new Date(date))} UTC`;

// The button of one order in "My orders"; pressing it sends "order:<id>" back to the bot.
export function orderButton(order) {
  return { text: say('orderButton', { number: order.number, status: statusText(order.status), total: formatMoney(order.totalCents) }), callback_data: `order:${order.id}` };
}

// One order, in full.
export function orderText(order) {
  const lines = [
    say('orderDetails', {
      number: order.number,
      status: statusText(order.status),
      date: utcDate(order.createdAt),
      items: order.items.map((item) => `${item.quantity} × ${item.name}  ${formatMoney(item.unitPriceCents * item.quantity)}`).join('\n'),
      subtotal: formatMoney(order.subtotalCents),
      shippingName: order.shipping.name,
      shippingPrice: order.shipping.priceCents ? formatMoney(order.shipping.priceCents) : 'free',
      total: formatMoney(order.totalCents),
    }),
  ];
  if (order.refundedCents > 0) lines.push(say('orderRefunded', { amount: formatMoney(order.refundedCents) }));
  if (order.status === 'pending_payment' && order.payBy) lines.push(say('orderPayBy', { payBy: utcDate(order.payBy) }));
  return lines.join('\n');
}

// A button that opens a page of the website. Telegram accepts only real https addresses in buttons,
// so locally (http://localhost) the address goes into the text instead: { button } or { line }.
export function siteLink(text, url) {
  return url.startsWith('https://') ? { button: { text, url } } : { line: url };
}
