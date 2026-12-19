import { AddressCollection } from './schema.js';
import { BaseModel } from '../../lib/BaseModel.js';
import { conflict, unauthorized } from '../../lib/errors.js';
import { settings } from '../settings/model.js';

// A customer's saved delivery address. Everybody works only with their own: the owner is always
// the logged-in user (never taken from the request body), and somebody else's address is a 404.
export class Address extends BaseModel {
  static schema = AddressCollection;
  static required = ['name', 'phone', 'line1', 'city', 'postalCode', 'country'];

  async create({ actor } = {}) {
    if (!actor) throw unauthorized();
    const { maxPerUser } = settings.addresses;
    if ((await Address.count({ user: actor.id })) >= maxPerUser) {
      throw conflict(settings.message('addressLimit', { max: maxPerUser }));
    }
    this.user = actor.id;
    return super.create();
  }

  // A guest checkout: the address typed there becomes the guest's saved address, so it is there
  // once they log in with an email code (account page, cart, the CRM card). Only for a guest user:
  // when the email belongs to an account, the order is that account's, but nobody who has not
  // logged in may add addresses to it. Not the same address twice, nothing past the limit.
  static async keepFromGuestCheckout(order, customer) {
    if (!customer.guest) return;
    const { name, phone, line1, line2, city, postalCode, country } = order.shippingAddress;
    const fields = { name, phone, line1, city, postalCode, country, ...(line2 && { line2 }) };
    // null also matches an address that has no line2 at all.
    if (await Address.findOne({ user: customer.id, ...fields, line2: line2 || null }, { required: false })) return;
    if ((await Address.count({ user: customer.id })) >= settings.addresses.maxPerUser) return;
    await new Address(fields).create({ actor: customer });
  }

  // The list is the actor's own addresses.
  static listFilter(query, { actor } = {}) {
    return { user: actor.id };
  }

  // One address of the actor's, by id.
  static async findOwn(id, actor) {
    return this.findOne({ _id: id, user: actor.id });
  }
}
