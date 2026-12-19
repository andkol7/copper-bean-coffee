// Loaded by Mocha before any test file (see .mocharc.json).
// Set before src/config.js is imported, so the app sees the test environment.
process.env.NODE_ENV = 'test';

// Root hooks, run around every test in every file.
export const mochaHooks = {
  // Who reacts to what (emails, sales numbers): loaded for tests that use the models without the app.
  async beforeAll() {
    await import('../src/listeners.js');
  },

  async beforeEach() {
    // Emails sent in tests land in mailer.outbox (never sent for real). Many actions send one now
    // (placing an order, a status change), so every test starts with an empty outbox and only
    // sees its own emails.
    const { mailer } = await import('../src/lib/mailer.js');
    mailer.outbox.length = 0;

    // .env (with the real bot token) is read in tests too, so nothing may reach the real Telegram:
    // every test starts with a gateway that refuses, and Telegram tests put their own fake in.
    const { telegramGateway } = await import('../src/lib/telegram.js');
    telegramGateway.fetch = async () => {
      throw new Error('A test tried to reach the real Telegram');
    };
  },
};
