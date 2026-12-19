// A way to carry a message to the customer beyond the website: email, Telegram.
// Each channel is a class of its own (email-channel.js...), the same idea as payment providers:
// the message knows nothing about how email or Telegram work.
//
//   class EmailChannel extends Channel {
//     static channel = 'email';
//     static async wants(message, { customer, conversation }) { ... }  // should this message go this way? (may be async)
//     static async send(message, { customer, conversation }) { ... }   // true: sent; false: skipped (switched off...)
// customer is null in a Telegram chat that is not linked yet.
//   }
//   Channel.register(EmailChannel);
export class Channel {
  static channel; // the name stored in a message's deliveries
  static #all = [];

  static register(channelClass) {
    if (!Channel.#all.includes(channelClass)) Channel.#all.push(channelClass);
  }

  static async wants(message, to) {
    return false;
  }

  static async send(message, to) {
    throw new Error(`${this.name}.send is not written`);
  }

  // Sends the message by every channel that wants it. Never throws: a channel that fails is
  // written down as failed, and the others still go.
  //   → [{ channel: 'email', status: 'sent' | 'skipped' | 'failed', at, error? }]
  static async deliver(message, to) {
    const deliveries = [];
    for (const channelClass of Channel.#all) {
      if (!(await channelClass.wants(message, to))) continue;
      try {
        const sent = await channelClass.send(message, to);
        deliveries.push({ channel: channelClass.channel, status: sent ? 'sent' : 'skipped', at: new Date() });
      } catch (err) {
        console.error(`Message ${message.id} was not sent by ${channelClass.channel}: ${err.message}`);
        deliveries.push({ channel: channelClass.channel, status: 'failed', at: new Date(), error: String(err.message).slice(0, 300) });
      }
    }
    return deliveries;
  }
}
