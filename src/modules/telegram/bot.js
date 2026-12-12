import { email as emailSchema, otpCode } from '../../lib/validation.js';
import { Otp } from '../otp/model.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { TelegramLink } from './link.js';
import { TelegramChat } from './model.js';

const say = (name, vars) => settings.botText(name, vars);
const HOUR_MS = 3_600_000;

// What the bot does with a message. Returns a short outcome ('linked-by-code', 'help'...) that the
// webhook answers with and the update log keeps, which makes the bot easy to test and to debug.
//
// Before a chat is linked to an account, the bot shows nothing private. Linking:
//   /start <token>   the link from the account page (the person was logged in on the site)
//   /link            asks for the account's email, emails a login code, waits for the code
export class TelegramBot {
  static async handle(update) {
    const message = update.message;
    if (!message?.text) return 'ignored'; // edits, photos, stickers...
    // Private chats only: in a group, other people would read the answers.
    if (message.chat?.type !== 'private') return 'ignored';

    const chat = await TelegramChat.fromMessage(message);
    const text = message.text.trim();
    // "/start abc", or "/start@DemoCoffeeStoreBot abc" (Telegram adds the bot name in some clients).
    const [, command, argument = ''] = text.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/) ?? [];

    try {
      switch (command) {
        case 'start':
          return await this.#start(chat, argument.trim());
        case 'link':
          return await this.#askEmail(chat);
        case 'unlink':
          return await this.#unlink(chat);
        case 'cancel':
          await chat.setStep(null);
          await chat.send(say('cancelled'));
          return 'cancelled';
        case 'help':
          await chat.send(say('help'));
          return 'help';
      }
      if (!command && waiting(chat, 'email')) return await this.#takeEmail(chat, text);
      if (!command && waiting(chat, 'code')) return await this.#takeCode(chat, text);
      await chat.send(chat.linked ? say('help') : say('welcome'));
      return 'help';
    } catch (err) {
      // The person gets an answer, and Telegram gets a 200: an error here would make Telegram send
      // the same update again and again (and, say, email another code each time).
      console.error(`Telegram update ${update.update_id} failed: ${err.message}`);
      await chat.send(say('failed'));
      return 'failed';
    }
  }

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
    await chat.send(user ? say('welcomeBack', { name: user.name, email: user.email }) : say('welcome'));
    return 'welcome';
  }

  static async #askEmail(chat) {
    if (chat.linked) {
      const user = await User.findById(chat.user, { required: false });
      await chat.send(say('alreadyLinked', { email: user?.email ?? '' }));
      return 'already-linked';
    }
    await chat.setStep({ kind: 'email' });
    await chat.send(say('askEmail'));
    return 'ask-email';
  }

  // The email: a login code is emailed to it, exactly as on the login page, so the answer is the
  // same whether there is such an account or not.
  static async #takeEmail(chat, text) {
    const parsed = emailSchema.safeParse(text);
    if (!parsed.success) {
      await chat.send(say('notAnEmail'));
      return 'not-an-email';
    }
    if (!(await this.#countCode(chat))) {
      await chat.send(say('tooManyCodes'));
      return 'too-many-codes';
    }
    try {
      await new Otp({ email: parsed.data }).create();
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
    if (!otpCode.safeParse(text).success) {
      await chat.send(say('askCode'));
      return 'ask-code';
    }
    const { email } = chat.step;
    const user = (await Otp.verify(email, text)) && (await User.findByEmail(email));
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
    await linked.send(say('linked', { name: user.name, email: user.email }));
    return outcome;
  }

  // One more email code for this chat, if the hour's limit allows: true, else false. Atomic, so
  // messages arriving together cannot both take the last one.
  static async #countCode(chat) {
    const hourAgo = new Date(Date.now() - HOUR_MS);
    const fresh = await TelegramChat.updateOne(
      { _id: chat.id, $or: [{ 'codes.since': { $exists: false } }, { 'codes.since': { $lt: hourAgo } }] },
      { $set: { codes: { since: new Date(), count: 1 } } },
      { required: false },
    );
    if (fresh) return true;
    const counted = await TelegramChat.updateOne(
      { _id: chat.id, 'codes.count': { $lt: settings.telegram.codesPerHour } },
      { $inc: { 'codes.count': 1 } },
      { required: false },
    );
    return Boolean(counted);
  }
}

// Is the chat in the middle of linking, at this step? A step older than a login code's lifetime is over.
function waiting(chat, kind) {
  return chat.step?.kind === kind && Date.now() - new Date(chat.step.at).getTime() < settings.otp.ttlMinutes * 60_000;
}
