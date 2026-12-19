// This module's shop settings as they are until an admin changes them (modules/settings collects
// every module's file into the settings page). A text may use only the {placeholders} its default uses.
export const SETTINGS = {
  // The customer card in the CRM shows this many latest orders.
  customers: {
    recentOrders: 5,
    // The card: how many products in "what they bought", and how many events in the timeline.
    topProducts: 10,
    timelineEvents: 30,
  },
};

// One line per section for the settings page.
export const ABOUT = {
  customers: 'The customer card in the CRM: how many orders, products and timeline events it shows.',
};
