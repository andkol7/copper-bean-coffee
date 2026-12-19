// The module's door: import conversations from here, never from the channel files one by one.
// Loading every channel's file registers its class (Conversation.register), so a conversation read
// from the database always becomes its channel's class. A new channel is added here too.
export { Conversation } from './model.js';
export { SiteConversation } from './site-conversation.js';
export { TelegramConversation } from './telegram-conversation.js';
