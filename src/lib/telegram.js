import { timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { serviceUnavailable, unauthorized } from './errors.js';
import { settings } from '../modules/settings/model.js';

// The Telegram Bot API without a library: every method is one HTTPS POST with JSON,
//   https://api.telegram.org/bot<token>/<method>
// and the answer is { ok: true, result } or { ok: false, error_code, description }.
// A server without TELEGRAM_BOT_TOKEN still starts; it just cannot talk to Telegram (503).
// Tests put a fake in telegramGateway.fetch and look at what was sent.
export const telegramGateway = {
  fetch: (...args) => fetch(...args),

  // telegramGateway.call('sendMessage', { chat_id, text }) -> result. A refusal throws a
  // TelegramError with Telegram's code: 403 = the person blocked the bot, 400 = a bad request.
  async call(method, params = {}, { timeoutSeconds = 10 } = {}) {
    if (!config.TELEGRAM_BOT_TOKEN) throw serviceUnavailable(settings.message('telegramNotSetUp'));
    // The token is part of the address, so this address never goes into an error message or a log.
    const res = await this.fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    });
    const body = await res.json().catch(() => ({}));
    if (!body.ok) throw new TelegramError(method, body.error_code ?? res.status, body.description);
    return body.result;
  },

  // https://t.me/<bot>?start=<payload>: opens the bot and sends it "/start <payload>" on Start.
  startLink(payload) {
    if (!config.TELEGRAM_BOT_USERNAME) throw serviceUnavailable(settings.message('telegramNotSetUp'));
    return `https://t.me/${config.TELEGRAM_BOT_USERNAME}?start=${payload}`;
  },
};

export class TelegramError extends Error {
  constructor(method, code, description) {
    super(`Telegram ${method} failed (${code}): ${description ?? 'no description'}`);
    this.code = code;
  }
}

// Proves an update comes from Telegram: when the webhook was set, we gave Telegram a secret, and it
// sends it back in the X-Telegram-Bot-Api-Secret-Token header of every update. Compared in constant
// time, so the answer time does not tell how much of a guess was right.
export function verifyTelegramWebhook(secret) {
  const expected = config.TELEGRAM_WEBHOOK_SECRET;
  if (!expected) throw serviceUnavailable(settings.message('telegramNotSetUp'));
  const given = Buffer.from(String(secret ?? ''));
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw unauthorized(settings.message('telegramSecretInvalid'));
}
