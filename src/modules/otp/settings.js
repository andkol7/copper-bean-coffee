// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  otp: {
    ttlMinutes: 10,
    maxAttempts: 5,
    resendCooldownSeconds: 60,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  otp: 'Login codes sent by email: how long a code works, how many tries, how soon a new one may be asked for.',
};
