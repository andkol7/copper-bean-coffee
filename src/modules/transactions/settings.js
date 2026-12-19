// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // Payments: how often the job reconcile-payments asks Stripe about payments still open, in case a
  // webhook was lost (or the server was down when it came).
  payments: {
    reconcileMinutes: 5,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  payments: 'How often payments still open are checked with Stripe, in case a webhook was lost.',
};
