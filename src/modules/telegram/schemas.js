import { z } from 'zod';

// Request schemas of the telegram routes (used in src/routes.js).

// PATCH /telegram/chat: news from the shop in my chat on or off.
export const telegramChatUpdate = z.strictObject({ notifications: z.boolean() });
