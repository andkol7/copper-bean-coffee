import { z } from 'zod';
import { atLeastOneField, objectId } from '../../lib/validation.js';

const text = z.string().trim().min(1).max(2000);

// GET /api/v1/notes?customer=id: always one customer's notes.
export const noteListQuery = z.object({ customer: objectId });

// POST /api/v1/notes. The author is the logged-in staff member, never taken from the body.
export const noteCreate = z.object({ customer: objectId, text, pinned: z.boolean().optional() });

// PATCH /api/v1/notes/:id
export const noteUpdate = atLeastOneField(z.object({ text, pinned: z.boolean() }).partial());
