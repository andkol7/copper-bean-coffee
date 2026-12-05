import { BaseController } from '../../lib/BaseController.js';
import { Note } from './model.js';

// Standard handlers: the rules (who may edit or delete) are in the model.
export const notes = new BaseController(Note);
