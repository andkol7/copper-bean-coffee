// The shop settings as they are until an admin changes them (see model.js). An admin may change any
// value here from the settings page; the database keeps only the changes. A text may use only the
// {placeholders} its default uses, so the code always knows how to fill it in.

export const DEFAULTS = {
  otp: {
    ttlMinutes: 10,
    maxAttempts: 5,
    resendCooldownSeconds: 60,
  },
  // Requests per IP address, for routes with a `rateLimit` field in routes.js.
  // `max` applies at once after a change; `windowMinutes` on the next restart.
  rateLimits: {
    login: { windowMinutes: 15, max: 10 },
    otp: { windowMinutes: 60, max: 5 },
    register: { windowMinutes: 60, max: 10 },
    order: { windowMinutes: 60, max: 20 },
    message: { windowMinutes: 10, max: 30 },
  },
  // Wrong passwords per email. After maxFailures, logging in with a password is closed for
  // that email for lockMinutes after the last failure; logging in with an email code still works,
  // so an attacker cannot lock the real user out.
  passwordLock: {
    maxFailures: 5,
    lockMinutes: 15,
  },
  // Order numbers are prefix + a counting number: CB-1001, CB-1002...
  // An order that is not paid within unpaidExpireMinutes is cancelled and its stock goes back
  // on the shelf (checked every sweepMinutes). Without this, anybody could empty the shop by
  // placing orders and never paying.
  orders: {
    numberPrefix: 'CB-',
    numberStart: 1001,
    unpaidExpireMinutes: 60,
    sweepMinutes: 5,
  },
  // The customer card in the CRM shows this many latest orders.
  customers: {
    recentOrders: 5,
    // The card: how many products in "what they bought", and how many events in the timeline.
    topProducts: 10,
    timelineEvents: 30,
  },
  // The request log (collection requestlogs): every API request, kept keepDays days.
  requestLogs: {
    enabled: true,
    keepDays: 14,
  },
  // Addresses of the website's pages, for emails and for the Stripe return pages when a client
  // does not send its own. {appUrl} is APP_URL from .env. Changing the site's pages is a change here,
  // not in the code.
  links: {
    order: '{appUrl}/order?id={orderId}',
    // A guest order: the token is after # so it never reaches a server log or another site.
    guestOrder: '{appUrl}/order?id={orderId}#token={token}',
    paymentSuccess: '{appUrl}/order?id={orderId}&payment=success',
    paymentCancelled: '{appUrl}/order?id={orderId}&payment=cancelled',
    // Where a customer reads and answers the shop's messages (the link in every message email).
    messages: '{appUrl}/messages',
    // The shop's front page (the bot's "Open the shop" button).
    shop: '{appUrl}/',
  },
  // Payments: how often the job reconcile-payments asks Stripe about payments still open, in case a
  // webhook was lost (or the server was down when it came).
  payments: {
    reconcileMinutes: 5,
  },
  // Sales reports (module hourly-stats). One record per UTC hour, added to as things happen; the
  // browser makes its own days of them. A report covers at most maxDays days and lists the
  // topProducts best sellers.
  reports: {
    maxDays: 366,
    topProducts: 10,
  },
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
    linked: 'Done, {name}! This chat is now linked to your shop account {email}. Press "My orders" or send /orders to see your orders.',
    alreadyLinked: 'This chat is already linked to {email}. Send /unlink first to link another account.',
    askEmail: 'Send the email of your shop account. We will email you a code to confirm it is yours.',
    notAnEmail: 'That does not look like an email. Send it like ann@example.com, or /cancel.',
    codeSent: 'If {email} has an account, we have emailed a 6-digit code to it. Send the code here.',
    askCode: 'Send the 6-digit code from the email, or /cancel.',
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
  // How many saved addresses one customer may keep.
  addresses: {
    maxPerUser: 10,
  },
  messages: {
    // The same answer whether the email is registered or not, so it cannot be used
    // to find out who has an account.
    otpCodeSent: 'If this email is registered, a login code has been sent to it.',
    otpCodeSentTelegram: 'If this email is registered and linked to Telegram, a login code has been sent to the Telegram chat.',
    otpCooldown: 'Wait {seconds} s before asking for a new code',
    // One message for a wrong email, password or code: never say which part was wrong.
    loginFailed: 'Wrong email, password or code',
    sessionExpired: 'Your session has expired, please log in again',
    tooManyRequests: 'Too many requests, please try again later',
    passwordLocked: 'Too many wrong passwords. Log in with a code from your email, or try again in {minutes} min',
    authRequired: 'Please log in first',
    forbidden: 'You do not have access to this',
    productUnavailable: 'A product in your order is not available any more',
    notEnoughStock: 'Not enough {name} in stock (left: {left})',
    shippingUnavailable: 'This shipping method is not available',
    shippingNotThere: 'This shipping method does not deliver to {country}',
    statusNotAllowed: 'An order cannot go from {from} to {to}',
    statusChanged: 'The order was changed by somebody else, please reload it',
    orderExpired: 'Payment time ran out',
    addressLimit: 'You can keep up to {max} addresses, please delete one first',
    noteNotYours: 'Only the author of a note (or an admin) may change or delete it',
    orderAddressRequired: 'Choose one of your saved addresses (addressId)',
    guestDetailsRequired: 'Without an account, send your email and the delivery address',
    emailTaken: 'This email already has an account. Log in with your password, or with a code sent to the email.',
    templateInUse: 'The shop sends this email: change it or switch it off, but it cannot be deleted',
    templateMustStayActive: 'The shop needs this email to send login or Telegram codes: it cannot be switched off',
    templateUnknownPlaceholders: 'Unknown placeholders: {unknown}. This email can use: {allowed}',
    cancelledByCustomer: 'you cancelled it',
    cancelledByShop: 'the shop cancelled it',
    notPayable: 'Only an order that is waiting for payment can be paid',
    paymentBeingConfirmed: 'This order has just been paid; Stripe is confirming it, please wait a moment',
    webhookSignatureInvalid: 'This request is not signed by Stripe',
    paidByCard: 'Paid by card{card}',
    paidAfterCancel: 'Paid when the order no longer waited for payment (cancelled, or paid another way): refund it',
    refundNotPossible: 'Only a payment that went through can be refunded',
    refundTooLarge: 'At most {left} can still be refunded from this payment',
    refundRefused: 'Stripe refused the refund: {reason}',
    refundNote: 'Refunded {amount}{reason}',
    refundNoReason: 'not given',
    refundMadeInStripe: 'Made in the Stripe Dashboard',
    // The reason chosen for a refund in the Stripe Dashboard, as the customer reads it.
    refundReasonRequested: 'requested by you',
    refundReasonDuplicate: 'the payment was taken twice',
    refundReasonFraud: 'the payment was not made by the card holder',
    paymentsNotSetUp: 'Card payments are not set up on this server',
    paymentProviderFailed: 'The payment service did not answer, please try again',
    returnUrlNotAllowed: 'The return address must be on this shop\'s website ({allowed})',
    slugNeeded: 'The slug could not be made from the name, please send one (letters, digits, hyphens)',
    ownRole: 'You cannot change your own role',
    deletedUserName: 'Deleted user',
    ownAccount: 'You cannot delete your own account here',
    wrongCurrentPassword: 'The current password is wrong',
    messageCustomerRequired: 'Say which customer to write to (customer)',
    messageConversationRequired: 'Say which conversation to read (conversation)',
    // How a staff member signs a message in the email, and the line about the order it is about.
    messageSignature: '{name} from Copper Bean Coffee',
    messageAboutOrder: 'About order {number}.',
    reportPeriodWrong: 'The period must start no later than it ends, and be at most {max} days long',
    telegramNotSetUp: 'Telegram is not set up on this server',
    telegramSecretInvalid: 'This request does not come from Telegram',
    settingUnknownPlaceholders: '{setting}: unknown placeholders {unknown}. It can use: {allowed}',
    settingLinkOutside: "{setting} must start with {appUrl}: links lead to this shop's website",
  },
};

// One line per section for the settings page, so an admin knows what they are changing.
export const ABOUT = {
  otp: 'Login codes sent by email: how long a code works, how many tries, how soon a new one may be asked for.',
  rateLimits: 'Requests per IP address in a window of minutes. A new max applies at once, a new window after a restart.',
  passwordLock: 'After this many wrong passwords for one email, password login waits; login with an email code still works.',
  orders: 'Order numbers (prefix and first number), how long an order waits for payment, how often unpaid ones are checked.',
  customers: 'The customer card in the CRM: how many orders, products and timeline events it shows.',
  requestLogs: 'The log of API requests: on or off, and how many days it is kept.',
  links: 'Pages of the website used in emails and after payment. {appUrl} is the site address from the server settings.',
  payments: 'How often payments still open are checked with Stripe, in case a webhook was lost.',
  reports: 'Sales reports: the longest period and how many best sellers are listed.',
  addresses: 'How many delivery addresses one customer may keep.',
  telegram: 'The Telegram bot: how long a link from the account page works, how many email codes and messages one chat may send in an hour.',
  bot: 'What the Telegram bot says. Words in {braces} are filled in by the shop.',
  messages: 'Short texts the shop shows or sends: errors, notices, notes. Words in {braces} are filled in by the shop.',
};
