// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // The request log (collection requestlogs): every API request, kept keepDays days.
  requestLogs: {
    enabled: true,
    keepDays: 14,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  requestLogs: 'The log of API requests: on or off, and how many days it is kept.',
};
