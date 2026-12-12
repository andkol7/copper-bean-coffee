import { randomInt } from 'node:crypto';
import { OtpCodeCollection } from './schema.js';
import { BaseModel } from '../../lib/BaseModel.js';
import { tooManyRequests } from '../../lib/errors.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { EmailTemplate } from '../email-templates/model.js';
import { settings } from '../settings/model.js';
import { TelegramChat } from '../telegram/model.js';
import { normalizeEmail, User } from '../users/model.js';

// A one-time login code. Limits come from settings.otp; it goes by email (template otp.code) or,
// with channel 'telegram', to the Telegram chat linked to the account (bot text loginCode).
//   await new Otp({ email }).create();                          // POST /api/v1/auth/otp
//   await new Otp({ email, channel: 'telegram' }).create();
//   const used = await Otp.verify(email, code);                 // the used code (with its channel) or false
export class Otp extends BaseModel {
  static schema = OtpCodeCollection;
  static required = ['email'];

  // The plain code and its owner live only in memory, between issue() and send();
  // private fields are not saved to the database.
  #code;
  #user;

  // Creates a code and sends it if the email belongs to a user.
  // A code is issued for every email, registered or not, and only the sending depends on it.
  // That way the answer, the resend cooldown (429) and the time taken (bcrypt) are the same
  // either way, so none of them tells whether an account exists. A code for an unknown email
  // is never sent, and logging in with it fails anyway: there is no such user. The same goes for
  // Telegram: an account without a linked chat gets the same answer, and no code.
  // template: which email carries it (the bot asks for telegram.link, which says what it is for).
  async create({ template = 'otp.code' } = {}) {
    this.email = normalizeEmail(this.email);
    this.channel ??= 'email';
    this.#user = await User.findByEmail(this.email);
    await this.issue();
    if (this.#user) {
      try {
        // A code nobody received must not stay valid.
        if (!(await this.send(template))) await this.delete({ required: false });
      } catch (err) {
        await this.delete({ required: false });
        throw err;
      }
    }
    return { message: settings.message(this.channel === 'telegram' ? 'otpCodeSentTelegram' : 'otpCodeSent') };
  }

  // Saves a new code for this email, replacing the previous one. Only the bcrypt hash is stored.
  async issue() {
    const { ttlMinutes, resendCooldownSeconds } = settings.otp;

    const previous = await Otp.findOne({ email: this.email }, { required: false });
    if (previous) {
      const secondsSince = (Date.now() - previous.createdAt.getTime()) / 1000;
      if (secondsSince < resendCooldownSeconds) {
        const seconds = Math.ceil(resendCooldownSeconds - secondsSince);
        throw tooManyRequests(settings.message('otpCooldown', { seconds }), seconds);
      }
      await previous.delete({ required: false });
    }

    // crypto.randomInt, not Math.random: Math.random is predictable and must not make secrets.
    this.#code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.codeHash = await hashPassword(this.#code);
    this.expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
    // super.create: the plain BaseModel save, not this class's create above.
    await super.create();
  }

  // Delivers the code; true if it went. Telegram only to a linked chat that has not blocked the bot.
  async send(template) {
    const vars = { name: this.#user.name, code: this.#code, ttlMinutes: settings.otp.ttlMinutes };
    if (this.channel === 'telegram') {
      const chat = await TelegramChat.ofUser(this.#user.id);
      return chat ? chat.send(settings.botText('loginCode', vars)) : false;
    }
    await EmailTemplate.send(template, { to: this.email, vars });
    return true;
  }

  // The used code (record.channel says where it went) only for the right, unexpired, unused code
  // with attempts left; otherwise false. The code is single-use.
  static async verify(email, code) {
    // Take one attempt atomically before comparing: parallel guesses cannot share the same
    // "attempts left" and slip past the limit. An expired or used-up code simply does not match.
    const record = await this.updateOne(
      { email: normalizeEmail(email), attempts: { $lt: settings.otp.maxAttempts }, expiresAt: { $gt: new Date() } },
      { $inc: { attempts: 1 } },
      { required: false },
    );

    // With no record, verifyPassword still spends the time of a real check (see password.js).
    const ok = await verifyPassword(code, record?.codeHash);
    if (!ok) return false;

    // Delete to use it up. If two requests with the right code race, only the one that actually
    // deleted the record wins.
    return (await record.delete({ required: false })) ? record : false;
  }
}
