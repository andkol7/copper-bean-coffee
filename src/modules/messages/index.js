// The module's door: import messages from here, never from the channel files one by one.
// Loading every channel's file registers it (Channel.register), so each message goes out by all
// of them. A new channel is added here too.
export { Message } from './model.js';
export { Channel } from './channel.js';
export { EmailChannel } from './email-channel.js';
export { TelegramChannel } from './telegram-channel.js';
