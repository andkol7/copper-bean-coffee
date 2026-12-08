import { z } from 'zod';
import { DEFAULTS } from './defaults.js';

// PATCH /api/v1/settings. The shape is made from the defaults, so a new setting in defaults.js
// can be changed from the page at once, and nothing else can be sent: an unknown section or key,
// or a value of the wrong kind, is a 400. null means "back to the default", for one value or a
// whole section. Any number is a whole number from 1 up: every number here is a count, a limit
// or minutes, and 0 would switch something off by accident.
function shapeOf(value) {
  if (typeof value === 'number') return z.number().int().min(1).max(1_000_000);
  if (typeof value === 'boolean') return z.boolean();
  if (typeof value === 'string') return z.string().trim().min(1).max(1000);
  const fields = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shapeOf(inner).nullable().optional()]));
  return z.strictObject(fields);
}

export const settingsUpdate = shapeOf(DEFAULTS).refine((value) => Object.keys(value).length > 0, 'Send at least one setting to change');
