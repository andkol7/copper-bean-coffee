import { randomBytes } from 'node:crypto';
import { BaseModel } from '../../lib/BaseModel.js';
import { sha256 } from '../../lib/hash.js';
import { telegramGateway } from '../../lib/telegram.js';
import { settings } from '../settings/model.js';
import { TelegramLinkCollection } from './schema.js';

// A one-time link from the account page to the bot. The logged-in person gets
//   https://t.me/<bot>?start=<token>
// and pressing Start in Telegram sends the bot "/start <token>": that chat then belongs to the account
// the link was made for. The token is 32 random characters (Telegram allows up to 64 of A-Z a-z 0-9 _ -),
// works settings.telegram.linkMinutes, once; a new link replaces the previous one.
export class TelegramLink extends BaseModel {
  static schema = TelegramLinkCollection;
  static required = ['tokenHash', 'user', 'expiresAt'];

  static async issue(user) {
    const url = telegramGateway.startLink('check'); // 503 before anything is saved, if there is no bot
    await this.deleteMany({ user: user.id });
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + settings.telegram.linkMinutes * 60_000);
    await new TelegramLink({ tokenHash: sha256(token), user: user.id, expiresAt }).create();
    return { url: url.replace(/check$/, token), expiresAt };
  }

  // The id of the account a token was made for, or null (unknown, used or expired). Taking the
  // record deletes it in the same step, so a token works once even if it is sent twice at once.
  static async redeem(token) {
    if (!/^[\w-]{1,64}$/.test(token)) return null;
    const link = await this.take({ tokenHash: sha256(token), expiresAt: { $gt: new Date() } });
    return link ? String(link.user) : null;
  }
}
