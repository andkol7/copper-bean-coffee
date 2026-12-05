import { BaseModel } from '../../lib/BaseModel.js';
import { forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { settings } from '../settings/model.js';
import { User } from '../users/model.js';
import { NoteCollection } from './schema.js';

// A note about a customer, for staff (the routes are staff only).
//   GET    /api/v1/notes?customer=id     a customer's notes, pinned first
//   POST   /api/v1/notes                 { customer, text, pinned? }
//   PATCH  /api/v1/notes/:id             { text?, pinned? }
//   DELETE /api/v1/notes/:id
// Anyone on the staff may pin or unpin a note; only its author (or an admin) may change its text
// or delete it, so nobody's words are rewritten under their name.
export class Note extends BaseModel {
  static schema = NoteCollection;
  static required = ['customer', 'text'];

  async create({ actor } = {}) {
    if (!actor) throw unauthorized();
    // Notes are about customers only (not staff, not a made-up id).
    const customer = await User.findOne({ _id: this.customer, role: 'customer' }, { required: false });
    if (!customer) throw notFound('Customer');
    this.author = actor.id;
    this.authorName = actor.name;
    return super.create();
  }

  async update({ text, pinned } = {}, { actor } = {}) {
    if (!actor) throw unauthorized();
    const changes = {};
    if (pinned !== undefined) changes.pinned = pinned;
    if (text !== undefined && text !== this.text) {
      this.#mustBeAuthor(actor);
      Object.assign(changes, { text, editedAt: new Date() });
    }
    return Object.keys(changes).length ? super.update(changes) : this;
  }

  async delete({ actor, ...options } = {}) {
    if (!actor) throw unauthorized();
    this.#mustBeAuthor(actor);
    return super.delete(options);
  }

  #mustBeAuthor(actor) {
    if (String(this.author) !== actor.id && actor.role !== 'admin') throw forbidden(settings.message('noteNotYours'));
  }

  static listFilter({ customer } = {}) {
    return { customer };
  }

  static listOptions() {
    return { sort: { pinned: -1, createdAt: -1, _id: -1 } };
  }

  // When an account is deleted its notes go too: they are personal data about that person.
  static async forgetCustomer(customerId) {
    return Note.deleteMany({ customer: customerId });
  }
}
