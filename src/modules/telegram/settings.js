// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // Telegram: a link from the account page to the bot works linkMinutes, once.
  telegram: {
    linkMinutes: 10,
    // Email codes one chat may ask for in an hour (so nobody can use the bot to flood inboxes).
    codesPerHour: 5,
    // Messages to the shop one chat may write in an hour (so nobody can flood the inbox).
    messagesPerHour: 30,
  },
  // What the Telegram bot says. Never anything private before the chat is linked to an account.
  bot: {
    welcome: 'Hello! This is Copper Bean Coffee. Write your question here and the shop will answer in this chat. To see your orders here and get news about them, link your shop account: press "Connect Telegram" on your account page, or send /link and confirm your email.',
    welcomeBack: 'Hello again, {name}! Your Telegram is linked to the shop account {email}.',
    help: 'Write your question here and the shop will answer in this chat.\n\nCommands:\n/link - link your shop account\n/cancel - stop what you started\n/help - this list\n\nOnce your account is linked, you can see your orders here.',
    helpLinked: 'Write your question here and the shop will answer in this chat.\n\nCommands:\n/orders - your latest orders\n/order CB-1001 - one order (or just send its number)\n/unlink - unlink your shop account\n/help - this list',
    // The command menu Telegram shows when you type "/": one command per line, "name - what it does".
    // Applied by `npm run telegram:setup`.
    commands: 'orders - My latest orders\norder - One order, like /order CB-1001\nlink - Link your shop account\nunlink - Unlink your shop account\nhelp - What I can do',
    linkExpired: 'This link has expired or was already used. Get a new one on your account page, or send /link.',
    linked: 'Done, {name}! This chat is now linked to your shop account {email}. Press "My orders" or send /orders to see your orders. News about your orders and the shop\'s answers will come here too (you can switch them off on your account page).',
    alreadyLinked: 'This chat is already linked to {email}. Send /unlink first to link another account.',
    askEmail: 'Send the email of your shop account. We will email you a code to confirm it is yours.',
    notAnEmail: 'That does not look like an email. Send it like ann@example.com, or /cancel.',
    codeSent: 'If {email} has an account, we have emailed a 6-digit code to it. Send the code here (or another email, if this one is wrong).',
    askCode: 'Send the 6-digit code from the email. Wrong email? Send the right one instead, or /cancel.',
    codeWrong: 'That code is wrong or has expired. Try again, or send /link for a new one.',
    cooldown: 'Please wait {seconds} s before asking for a new code.',
    tooManyCodes: 'You have asked for too many codes. Please try again in an hour.',
    failed: 'Something went wrong on our side. Please try again in a few minutes.',
    // The login code asked for on the login page with "Send to Telegram".
    loginCode: 'Your Copper Bean Coffee login code: {code}\nIt works once, for {ttlMinutes} minutes. Never share it: we will never ask you for it. If you did not ask for it, ignore this message.',
    cancelled: 'Stopped. Send /help to see what I can do.',
    // A message written here goes to the shop's inbox. The thanks is sent for the first message
    // of a talk (not for every message), the second one when the chat is not linked yet.
    messageReceived: 'Thanks, the shop has your message and will answer here.',
    messageReceivedNotLinked: 'Thanks, the shop has your message and will answer here. We do not know your shop account yet: to talk about your orders, send /link first.',
    tooManyMessages: 'You have sent a lot of messages. Please wait a while: the shop will answer here.',
    // A staff answer, as it arrives in the chat. {about} is "About order CB-1001." or empty.
    shopMessage: '{author}:\n{text}\n{about}',
    // An answer from the shop in the website conversation, copied to the linked chat; the button
    // (or the address, locally) opens the website conversation to answer there.
    siteMessage: 'New answer on the website from {author}:\n{text}\n{about}',
    buttonAnswer: 'Answer on the website',
    // News about an order, with a button that shows it.
    // The button under the news: shows the order in the chat.
    buttonShowOrder: 'Show order {number}',
    notifyPaid: 'Order {number} is paid, thank you! We are packing it.',
    notifyShipped: 'Order {number} is on its way.',
    notifyCancelled: 'Order {number} was cancelled: {reason}.', // with the note staff gave, or "not paid in time"
    notifyCancelledByShop: 'The shop cancelled order {number}.', // without a note
    notifyRefunded: 'We refunded {amount} for order {number}: {reason}.',
    unlinked: 'This chat is not linked to a shop account any more.',
    notLinked: 'This chat is not linked to a shop account. Send /link to link one.',
    buttonOrders: 'My orders',
    buttonSite: 'Open on the website',
    buttonShop: 'Open the shop',
    ordersTitle: 'Your latest orders. Press one to see it:',
    noOrders: 'You have no orders yet.',
    // The button of one order in the list.
    orderButton: '{number} · {status} · {total}',
    orderDetails: 'Order {number}: {status}\nPlaced {date}\n\n{items}\n\nItems: {subtotal}\nDelivery ({shippingName}): {shippingPrice}\nTotal: {total}',
    orderRefunded: 'Refunded: {amount}',
    orderPayBy: 'Please pay by {payBy}, otherwise the order is cancelled.',
    orderNotFound: 'You have no order {number}. Send /orders to see your orders.',
    statusPendingPayment: 'waiting for payment',
    statusPaid: 'paid, we are packing it',
    statusShipped: 'on its way',
    statusCompleted: 'delivered',
    statusCancelled: 'cancelled',
    statusRefunded: 'refunded',
    replaced: 'Your shop account {email} was linked to another Telegram chat, so this one is not linked any more.',
  },
};

// One line per section for the settings page.
export const ABOUT = {
  telegram: 'The Telegram bot: how long a link from the account page works, how many email codes and messages one chat may send in an hour.',
  bot: 'What the Telegram bot says. Words in {braces} are filled in by the shop.',
};
