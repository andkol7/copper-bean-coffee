// npm run telegram:setup [-- https://your-site.example]
//
// Tells Telegram about the bot, once (and again after the commands change in Settings):
//   - the command menu people see when they type "/" (settings.bot.commands: "name - what it does" per line);
//   - with an address: the webhook, so Telegram sends every update to <address>/api/v1/telegram/webhook
//     with our TELEGRAM_WEBHOOK_SECRET in a header. For the server on Render. Locally do not give an
//     address: `npm run telegram:poll` does the job there (and switches the webhook off).
// Reads the settings from the database (an admin may have changed the commands), changes nothing there.
import { config } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db.js';
import { telegramGateway } from '../src/lib/telegram.js';
import { settings } from '../src/modules/settings/model.js';

const site = process.argv[2]?.replace(/\/+$/, '');
if (!config.TELEGRAM_BOT_TOKEN) {
  console.error('Set TELEGRAM_BOT_TOKEN in .env first.');
  process.exit(1);
}
if (site && (!site.startsWith('https://') || !config.TELEGRAM_WEBHOOK_SECRET)) {
  console.error('A webhook needs an https:// address and TELEGRAM_WEBHOOK_SECRET in .env.');
  process.exit(1);
}

await connectDb(config.MONGODB_URI);
try {
  await settings.load();
  const bot = await telegramGateway.call('getMe');

  const commands = settings.bot.commands
    .split('\n')
    .map((line) => line.match(/^\s*\/?(\w+)\s*-\s*(.+?)\s*$/))
    .filter(Boolean)
    .map(([, command, description]) => ({ command: command.toLowerCase(), description }));
  await telegramGateway.call('setMyCommands', { commands });
  console.log(`@${bot.username}: ${commands.length} commands in the menu (${commands.map((c) => `/${c.command}`).join(', ')}).`);

  if (site) {
    const url = `${site}/api/v1/telegram/webhook`;
    await telegramGateway.call('setWebhook', { url, secret_token: config.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'] });
    console.log(`Webhook: ${url}`);
  } else {
    const info = await telegramGateway.call('getWebhookInfo');
    console.log(`Webhook: ${info.url || 'none (locally use npm run telegram:poll)'}`);
  }
} finally {
  await disconnectDb();
}
