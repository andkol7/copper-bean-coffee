// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // Sales reports (module hourly-stats). One record per UTC hour, added to as things happen; the
  // browser makes its own days of them. A report covers at most maxDays days and lists the
  // topProducts best sellers.
  reports: {
    maxDays: 366,
    topProducts: 10,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  reports: 'Sales reports: the longest period and how many best sellers are listed.',
};
