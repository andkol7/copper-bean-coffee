import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record class in model.js works on top of it.

// ---------- Note ----------

// What staff write down about a customer for each other ("call after 6 pm", "allergic to nuts").
// Only staff ever see notes: they are kept apart from messages, so a note can never reach the customer.
const noteSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // The author's name as it was when they wrote it, like a signature (a copy, as orders copy items).
    authorName: { type: String, required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    // Pinned notes stay at the top of the card.
    pinned: { type: Boolean, default: false },
    editedAt: { type: Date },
  },
  { timestamps: true },
);

// A customer's notes: pinned first, then newest.
noteSchema.index({ customer: 1, pinned: -1, createdAt: -1 });

noteSchema.plugin(toJSONPlugin);

export const NoteCollection = mongoose.model('Note', noteSchema);
