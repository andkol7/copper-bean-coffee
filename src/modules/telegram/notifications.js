import { formatMoney } from '../../lib/template.js';
import { settings } from '../settings/model.js';
import { TelegramChat } from './model.js';
import { siteLink } from './order-view.js';

const say = (name, vars) => settings.botText(name, vars);

// News for the customer's own Telegram chat about their orders. The order only tells what happened
// (events in src/listeners.js); this decides whether the chat hears about it and what it says.
// (The shop's answers on the website reach the chat as a message channel: messages/telegram-channel.js.)
//
// Only a chat that is linked to the account, has notifications on (the switch on the account page)
// and has not blocked the bot. Telegram lets a bot write only to people who started it, which is
// always true for a linked chat. Like the emails, a message that cannot go never breaks the order:
// TelegramChat#send logs it and never throws.
export class TelegramNotifications {
  // order.status-changed: paid, shipped, cancelled. Not when the customer cancelled it themselves
  // (they have just pressed the button), not for completed, and a refund has its own news below.
  static async statusChanged({ order, to, actor, note }) {
    let key = { paid: 'notifyPaid', shipped: 'notifyShipped', cancelled: 'notifyCancelled' }[to];
    if (!key) return;
    if (to === 'cancelled' && actor && String(actor.id) === String(order.customer)) return;
    if (to === 'cancelled' && !note) key = 'notifyCancelledByShop';
    await TelegramNotifications.#aboutOrder(order, say(key, { number: order.number, reason: note }));
  }

  // order.refunded: all of it or a part.
  static async refunded({ order, amountCents, reason }) {
    const text = say('notifyRefunded', {
      number: order.number,
      amount: formatMoney(amountCents),
      reason: reason || settings.message('refundNoReason'),
    });
    await TelegramNotifications.#aboutOrder(order, text);
  }

  // The order's news with a button that shows the order in the chat (and the website's when https).
  static async #aboutOrder(order, text) {
    const chat = await TelegramChat.forNews(order.customer);
    if (!chat) return;
    const site = siteLink(say('buttonSite'), settings.link('order', { orderId: order.id }));
    // Short: the news above already says what happened (the list's button with status and total
    // would repeat it, and show the status before a partial refund as if nothing changed).
    const show = { text: say('buttonShowOrder', { number: order.number }), callback_data: `order:${order.id}` };
    const rows = [[show], site.button && [site.button]].filter(Boolean);
    await chat.send([text, site.line].filter(Boolean).join('\n'), { reply_markup: { inline_keyboard: rows } });
  }

}
