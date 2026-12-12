import { BaseModel } from '../../lib/BaseModel.js';
import { TelegramBot } from './bot.js';
import { TelegramUpdateCollection } from './schema.js';

const KEEP_DAYS = 2;

// What Telegram sends us: one update per message (by webhook on the server, or by
// `npm run telegram:poll` locally, which hands them to the same webhook). Telegram sends an update
// again until it gets a 200, so a known update_id is skipped instead of being answered twice.
export class TelegramUpdate extends BaseModel {
  static schema = TelegramUpdateCollection;

  static async receive(update) {
    if (!Number.isInteger(update?.update_id)) return 'ignored';
    if (await this.findOne({ _id: update.update_id }, { required: false })) return 'duplicate';

    const outcome = await TelegramBot.handle(update);

    // Written after the handling, as for Stripe: if handling failed, Telegram gets an error and sends
    // the update again, and it is not wrongly marked as done.
    await this.schema
      .create({ _id: update.update_id, outcome, expiresAt: new Date(Date.now() + KEEP_DAYS * 24 * 60 * 60_000) })
      .catch((err) => {
        if (err.code !== 11000) throw err; // the same update handled in parallel
      });
    return outcome;
  }
}
