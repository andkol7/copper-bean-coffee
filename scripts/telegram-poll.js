// npm run telegram:poll [-- <webhook address>]
//
// Locally Telegram cannot reach the server (localhost), so this script fetches the bot's updates with
// getUpdates (long polling) and hands each one to the local webhook, with the same secret header
// Telegram would send. The server then works exactly as it will on Render with a real webhook.
// Like `stripe listen`, it runs next to `npm run dev`.
//
// getUpdates and a webhook cannot both be on: the script switches the webhook off when it starts.
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../src/config.js';
import { telegramGateway } from '../src/lib/telegram.js';

if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_WEBHOOK_SECRET) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in .env first.');
  process.exit(1);
}

const target = process.argv[2] ?? `http://localhost:${config.PORT}/api/v1/telegram/webhook`;
const bot = await telegramGateway.call('getMe');
await telegramGateway.call('deleteWebhook');
console.log(`Listening to @${bot.username}; updates go to ${target}. Ctrl+C to stop.`);
process.on('SIGINT', () => process.exit(0));

let offset = 0; // Telegram forgets updates below the offset: an update is confirmed only once delivered
for (;;) {
  let updates;
  try {
    // Telegram holds the request up to 25 s until something comes, so this loop is not busy.
    updates = await telegramGateway.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, { timeoutSeconds: 35 });
  } catch (err) {
    console.error(`Could not get updates: ${err.message}. Trying again in 3 s.`);
    await sleep(3000);
    continue;
  }

  for (const update of updates) {
    try {
      const res = await fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': config.TELEGRAM_WEBHOOK_SECRET },
        body: JSON.stringify(update),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${res.status} ${body.error?.message ?? ''}`.trim());
      console.log(`${new Date().toLocaleTimeString()}  update ${update.update_id}: ${body.outcome}`);
      offset = update.update_id + 1;
    } catch (err) {
      // The server is down or restarting (nodemon): keep the update and try again.
      console.error(`Update ${update.update_id} was not delivered (${err.message}). Trying again in 3 s.`);
      await sleep(3000);
      break;
    }
  }
}
