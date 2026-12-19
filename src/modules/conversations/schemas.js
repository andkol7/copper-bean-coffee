import { z } from 'zod';
import { atLeastOneField, objectId } from '../../lib/validation.js';
import { CONVERSATION_CHANNELS, CONVERSATION_STATUSES } from './schema.js';

// GET /api/v1/conversations (the filters are for staff; a customer always gets their own)
export const conversationListQuery = z.object({
  status: z.enum(CONVERSATION_STATUSES).optional(),
  assignee: z.union([z.enum(['me', 'none']), objectId]).optional(),
  customer: objectId.optional(),
  unread: z.literal('true').optional(),
  channel: z.enum(CONVERSATION_CHANNELS).optional(),
});

// PATCH /api/v1/conversations/:id. read: true is for anybody in it; status and assignee for staff.
export const conversationUpdate = atLeastOneField(
  z.object({ read: z.literal(true), status: z.enum(CONVERSATION_STATUSES), assignee: objectId.nullable() }).partial(),
);
