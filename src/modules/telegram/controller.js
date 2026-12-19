import { BaseController } from '../../lib/BaseController.js';
import { verifyTelegramWebhook } from '../../lib/telegram.js';
import { config } from '../../config.js';
import { notFound } from '../../lib/errors.js';
import { settings } from '../settings/model.js';
import { TelegramLink } from './link.js';
import { TelegramChat } from './model.js';
import { TelegramUpdate } from './update.js';

// /api/v1/telegram: the logged-in person's own Telegram connection, and the bot's webhook.
// Not standard handlers: "my chat" is found by the login, not by an id in the URL.
class TelegramController extends BaseController {
  // GET /telegram/chat: is my account linked to a Telegram chat?
  async myChat(req, res) {
    const chat = await TelegramChat.ofUser(req.user.id);
    res.json({
      bot: config.TELEGRAM_BOT_USERNAME ?? null,
      linked: Boolean(chat),
      ...(chat && { username: chat.username ?? null, name: chat.name, linkedAt: chat.linkedAt, blocked: Boolean(chat.blockedAt), notifications: chat.notifications }),
    });
  }

  // PATCH /telegram/chat { notifications }: news from the shop in my chat on or off.
  async updateMyChat(req, res) {
    const chat = await TelegramChat.ofUser(req.user.id);
    if (!chat) throw notFound(settings.message('telegramNotLinked'));
    await chat.setNotifications(req.valid.body.notifications);
    await this.myChat(req, res);
  }

  // POST /telegram/links: a one-time link that opens the bot and links the chat to my account.
  async createLink(req, res) {
    res.status(201).json(await TelegramLink.issue(req.user));
  }

  // DELETE /telegram/chat: unlink my account from its chat (the chat is told).
  async unlinkMyChat(req, res) {
    const chat = await TelegramChat.ofUser(req.user.id);
    if (chat) {
      await chat.unlink();
      await chat.send(settings.botText('unlinked'));
    }
    res.status(204).end();
  }

  // POST /telegram/webhook: an update from Telegram, proven by the secret header (no login).
  async receive(req, res) {
    verifyTelegramWebhook(req.get('x-telegram-bot-api-secret-token')); // 401 when it is not Telegram
    const outcome = await TelegramUpdate.receive(req.body);
    // Any 2xx tells Telegram it arrived; an error makes Telegram send it again.
    res.json({ ok: true, outcome });
  }
}

export const telegram = new TelegramController(TelegramChat);
