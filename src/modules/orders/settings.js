// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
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
};

// One line per section for the settings page.
export const ABOUT = {
  orders: 'Order numbers (prefix and first number), how long an order waits for payment, how often unpaid ones are checked.',
};
