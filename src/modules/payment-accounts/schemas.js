import { z } from 'zod';

// DELETE /api/v1/cards/:id: a Stripe card id (pm_...).
export const cardParams = z.object({ id: z.string().regex(/^pm_[A-Za-z0-9_]{1,100}$/, 'A saved card id like pm_...') });
