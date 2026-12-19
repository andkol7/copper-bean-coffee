// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // Wrong passwords per email. After maxFailures, logging in with a password is closed for
  // that email for lockMinutes after the last failure; logging in with an email code still works,
  // so an attacker cannot lock the real user out.
  passwordLock: {
    maxFailures: 5,
    lockMinutes: 15,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  passwordLock: 'After this many wrong passwords for one email, password login waits; login with an email code still works.',
};
