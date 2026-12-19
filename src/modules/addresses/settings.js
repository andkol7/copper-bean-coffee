// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // How many saved addresses one customer may keep.
  addresses: {
    maxPerUser: 10,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  addresses: 'How many delivery addresses one customer may keep.',
};
