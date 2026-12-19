import { telegramGateway } from '../../lib/telegram.js';
import { email as emailSchema, objectId, otpCode } from '../../lib/validation.js';
import { Message } from '../messages/index.js';
import { Order } from '../orders/model.js';
import { Otp } from '../otp/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { TelegramLink } from './link.js';
import { TelegramChat } from './model.js';
import { orderButton, orderText, siteLink } from './order-view.js';

const say = (name, vars) => settings.botText(name, vars);
const HOUR_MS = 3_600_000;
const LATEST_ORDERS = 5;

// What the bot does with a message or a button press. Returns a short outcome ('linked-by-code',
// 'orders'...) that the webhook answers with and the update log keeps: easy to test and to debug.
//
// Before a chat is linked to an account, the bot shows nothing private. Linking:
//   /start <token>   the link from the account page (the person was logged in on the site)
//   /link            asks for the account's email, emails a code (template telegram.link), waits for it
// Linked chats get their orders: /orders, /order CB-1001 (or just the number), and the buttons under the messages.
// Anything else a person writes goes to the shop's inbox as a message (a Telegram conversation,
// modules/conversations); staff answers come back to this chat. A chat that is not linked can
// write too: staff see it as "not linked" and do not share order details there.
export class TelegramBot {
  static async handle(update) {
    if (update.callback_query) return this.#press(update.callback_query);

    const message = update.message;
    if (!message?.text) return 'ignored'; // edits, photos, stickers...
    // Private chats only: in a group, other people would read the answers.
    if (message.chat?.type !== 'private') return 'ignored';

    const chat = await TelegramChat.fromMessage(message);
    const text = message.text.trim();
    // "/start abc", or "/start@DemoCoffeeStoreBot abc" (Telegram adds the bot name in some clients).
    const [, command, argument = ''] = text.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/) ?? [];

    return this.#safely(chat, update, async () => {
      switch (command) {
        case 'start':
          return this.#start(chat, argument.trim());
        case 'link':
          return this.#askEmail(chat);
        case 'unlink':
          return this.#unlink(chat);
        case 'orders':
          return this.#orders(chat);
        case 'order':
          return this.#orderByNumber(chat, argument.trim());
        case 'cancel':
          await chat.setStep(null);
          await chat.send(say('cancelled'), menu(chat));
          return 'cancelled';
        case 'help':
          return this.#help(chat);
      }
      if (!command && waiting(chat, 'email')) return this.#takeEmail(chat, text);
      if (!command && waiting(chat, 'code')) return this.#takeCode(chat, text);
      // People often send just the number ("CB-1001", "1001") instead of the command.
      if (!command && chat.linked && orderNumber(text)) return this.#orderByNumber(chat, text);
      if (!command) return this.#toShop(chat, text);
      return this.#help(chat); // a command the bot does not know
    });
  }

  // A press on an inline button: its callback_data is "orders" or "order:<id>".
  static async #press(press) {
    // Telegram shows a spinner on the button until it is answered; answer at once, whatever happens next.
    await telegramGateway.call('answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
    if (press.message?.chat?.type !== 'private') return 'ignored';
    const chat = await TelegramChat.fromMessage({ from: press.from, chat: press.message.chat });
    return this.#safely(chat, { update_id: press.id }, async () => {
      if (press.data === 'orders') return this.#orders(chat);
      const [, id] = String(press.data).match(/^order:(.+)$/) ?? [];
      if (id) return this.#orderById(chat, id);
      return 'ignored';
    });
  }

  // The person always gets an answer and Telegram always gets a 200: an error here would make
  // Telegram send the same update again and again (and, say, email another code each time).
  static async #safely(chat, update, work) {
    try {
      return await work();
    } catch (err) {
      console.error(`Telegram update ${update.update_id} failed: ${err.message}`);
      await chat.send(say('failed'));
      return 'failed';
    }
  }

  // ---------- Linking ----------

  // /start: opened from the account page (with a token), or just Start in the bot.
  static async #start(chat, token) {
    if (token) {
      const userId = await TelegramLink.redeem(token);
      const user = userId && (await User.findById(userId, { required: false }));
      if (!user || user.deletedAt) {
        await chat.send(say('linkExpired'));
        return 'link-expired';
      }
      return this.#link(chat, user, 'linked-by-link');
    }
    const user = chat.linked && (await User.findById(chat.user, { required: false }));
    await chat.send(user ? say('welcomeBack', { name: user.name, email: user.email }) : say('welcome'), menu(chat));
    return 'welcome';
  }

  static async #askEmail(chat) {
    if (chat.linked) {
      const user = await User.findById(chat.user, { required: false });
      await chat.send(say('alreadyLinked', { email: user?.email ?? '' }), menu(chat));
      return 'already-linked';
    }
    await chat.setStep({ kind: 'email' });
    await chat.send(say('askEmail'));
    return 'ask-email';
  }

  // The email: a code is emailed to it, exactly as on the login page, so the answer is the same
  // whether there is such an account or not. The email says it is for linking Telegram.
  static async #takeEmail(chat, text) {
    const parsed = emailSchema.safeParse(text);
    if (!parsed.success) {
      await chat.send(say('notAnEmail'));
      return 'not-an-email';
    }
    if (!(await this.#allow(chat, 'codes', settings.telegram.codesPerHour))) {
      await chat.send(say('tooManyCodes'));
      return 'too-many-codes';
    }
    try {
      await new Otp({ email: parsed.data }).create({ template: 'telegram.link' });
    } catch (err) {
      if (err.status !== 429) throw err;
      await chat.send(say('cooldown', { seconds: err.retryAfterSeconds ?? settings.otp.resendCooldownSeconds }));
      return 'cooldown';
    }
    await chat.setStep({ kind: 'code', email: parsed.data });
    await chat.send(say('codeSent', { email: parsed.data }));
    return 'code-sent';
  }

  // The code from the email. Otp.verify keeps the limits (5 tries, expiry, used once).
  static async #takeCode(chat, text) {
    // An email instead of the code: the first one was mistyped; a code goes to this one instead.
    if (emailSchema.safeParse(text).success) return this.#takeEmail(chat, text);
    if (!otpCode.safeParse(text).success) {
      await chat.send(say('askCode'));
      return 'ask-code';
    }
    const { email } = chat.step;
    // Only a code that went by email proves the email (not one asked for with "Send to Telegram").
    const used = await Otp.verify(email, text);
    const user = used?.channel === 'email' && (await User.findByEmail(email));
    if (!user) {
      await chat.send(say('codeWrong'));
      return 'code-wrong';
    }
    // The code came back from the email: the email is theirs (a guest becomes an ordinary account).
    return this.#link(chat, await user.proveEmail(), 'linked-by-code');
  }

  static async #unlink(chat) {
    if (!chat.linked) {
      await chat.send(say('notLinked'));
      return 'not-linked';
    }
    await chat.unlink();
    await chat.send(say('unlinked'));
    return 'unlinked';
  }

  static async #link(chat, user, outcome) {
    const linked = await chat.linkTo(user);
    // What the chat wrote to the shop before is the account's now: staff see whose it is.
    await Message.joinTelegramChat(linked);
    await linked.send(say('linked', { name: user.name, email: user.email }), menu(linked));
    return outcome;
  }

  // ---------- Talking to the shop ----------

  // A message for the shop. Thanks only for the first message of a talk (a new conversation, or
  // one the shop already answered or closed), not after every line.
  static async #toShop(chat, text) {
    if (!(await this.#allow(chat, 'sent', settings.telegram.messagesPerHour))) {
      await chat.send(say('tooManyMessages'));
      return 'too-many-messages';
    }
    const { conversation } = await Message.fromTelegram(chat, text);
    if (!conversation.lastMessageAt || conversation.status !== 'open') {
      await chat.send(chat.linked ? say('messageReceived') : say('messageReceivedNotLinked'), menu(chat));
    }
    return 'message';
  }

  // ---------- Orders (linked chats only) ----------

  static async #orders(chat) {
    if (!(await this.#mustBeLinked(chat))) return 'not-linked';
    const { items } = await Order.list({ customer: chat.user }, { limit: LATEST_ORDERS });
    if (items.length === 0) {
      const shop = siteLink(say('buttonShop'), settings.link('shop'));
      await chat.send([say('noOrders'), shop.line].filter(Boolean).join('\n'), shop.button ? keyboard([shop.button]) : {});
      return 'no-orders';
    }
    await chat.send(say('ordersTitle'), keyboard(...items.map((order) => [orderButton(order)])));
    return 'orders';
  }

  // /order CB-1001 (or cb1001, #1001, 1001): only an order of this chat's account.
  // /order alone gives the list to pick from.
  static async #orderByNumber(chat, text) {
    if (!text) return this.#orders(chat);
    if (!(await this.#mustBeLinked(chat))) return 'not-linked';
    const number = orderNumber(text);
    const order = number && (await Order.findOne({ number, customer: chat.user }, { required: false }));
    return this.#showOrder(chat, order, number ?? text.slice(0, 40));
  }

  // A press on an order in the list. The id comes from our own button, but it is checked like any
  // input: a well-formed id, and an order of this chat's account.
  static async #orderById(chat, id) {
    if (!(await this.#mustBeLinked(chat))) return 'not-linked';
    const order = objectId.safeParse(id).success ? await Order.findOne({ _id: id, customer: chat.user }, { required: false }) : null;
    return this.#showOrder(chat, order, '');
  }

  static async #showOrder(chat, order, number) {
    if (!order) {
      await chat.send(say('orderNotFound', { number }));
      return 'order-not-found';
    }
    const site = siteLink(say('buttonSite'), settings.link('order', { orderId: order.id }));
    const text = [orderText(order), site.line].filter(Boolean).join('\n\n');
    await chat.send(text, keyboard(...[site.button && [site.button], [{ text: say('buttonOrders'), callback_data: 'orders' }]].filter(Boolean)));
    return 'order';
  }

  static async #mustBeLinked(chat) {
    if (chat.linked) return true;
    await chat.send(say('notLinked'));
    return false;
  }

  static async #help(chat) {
    await chat.send(chat.linked ? say('helpLinked') : say('help'), menu(chat));
    return 'help';
  }

  // One more of something counted per hour (field codes: email codes, sent: messages to the shop),
  // if the limit allows: true, else false. Atomic, so messages arriving together cannot both take
  // the last one.
  static async #allow(chat, field, limit) {
    const hourAgo = new Date(Date.now() - HOUR_MS);
    const fresh = await TelegramChat.updateOne(
      { _id: chat.id, $or: [{ [`${field}.since`]: { $exists: false } }, { [`${field}.since`]: { $lt: hourAgo } }] },
      { $set: { [field]: { since: new Date(), count: 1 } } },
      { required: false },
    );
    if (fresh) return true;
    const counted = await TelegramChat.updateOne({ _id: chat.id, [`${field}.count`]: { $lt: limit } }, { $inc: { [`${field}.count`]: 1 } }, { required: false });
    return Boolean(counted);
  }
}

// Is the chat in the middle of linking, at this step? A step older than a login code's lifetime is over.
function waiting(chat, kind) {
  return chat.step?.kind === kind && Date.now() - new Date(chat.step.at).getTime() < settings.otp.ttlMinutes * 60_000;
}

// The order number the person meant, written the way the shop writes it ("CB-1001"), or null.
// Takes "CB-1001", "cb1001", "cb 1001", "#1001" or "1001" with the prefix from settings (CB-).
function orderNumber(text) {
  const prefix = settings.orders.numberPrefix.toUpperCase();
  const letters = prefix.replace(/[^A-Z0-9]/g, '');
  const compact = text.toUpperCase().replace(/[\s#-]/g, '');
  const [, digits] = compact.match(new RegExp(`^(?:${letters})?(\\d{1,12})$`)) ?? [];
  return digits ? prefix + digits : null;
}

// Buttons under a message: each argument is one row of buttons.
function keyboard(...rows) {
  return { reply_markup: { inline_keyboard: rows } };
}

// The buttons a linked chat gets under the bot's answers.
function menu(chat) {
  return chat.linked ? keyboard([{ text: say('buttonOrders'), callback_data: 'orders' }]) : {};
}
