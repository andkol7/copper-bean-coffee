import { z } from 'zod';
import { objectId } from '../../lib/validation.js';

// GET /api/v1/messages. Staff name the conversation; a customer always gets their own.
export const messageListQuery = z.object({ conversation: objectId.optional() });

// POST /api/v1/messages. The author is the logged-in user, never taken from the body.
// conversation: staff only, where they answer (website or Telegram). customer: staff only, whom
// they write to on the website. order: the order it is about (theirs).
export const messageCreate = z.object({
  text: z.string().trim().min(1).max(2000),
  conversation: objectId.optional(),
  customer: objectId.optional(),
  order: objectId.optional(),
});
