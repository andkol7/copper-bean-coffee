import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes in model.js work on top of it.

// ---------- Order ----------

export const ORDER_STATUSES = ['pending_payment', 'paid', 'shipped', 'completed', 'cancelled', 'refunded'];
// Orders whose money the shop has: what a customer has "spent" (a refund takes it back out).
export const SPENT_STATUSES = ['paid', 'shipped', 'completed'];
// Orders that were paid at some point, the fully refunded ones included: what came in, before refunds.
export const PAID_STATUSES = [...SPENT_STATUSES, 'refunded'];

const { ObjectId } = mongoose.Schema.Types;

const wholeCents = () => ({
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isInteger, message: 'must be a whole number of cents' },
});

// The name and price are COPIED from the product when the order is made, so changing or hiding
// a product later never rewrites an order that was already placed. `product` stays as a link.
const orderItemSchema = new mongoose.Schema(
  {
    product: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    unitPriceCents: wholeCents(),
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isInteger, message: 'quantity must be a whole number' },
    },
  },
  { _id: false },
);

// Who ordered without an account: the email the order belongs to, and the name to greet.
const orderGuestSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
  },
  { _id: false },
);

// Who changed the status, to what, and when. `by` is empty when the system did it (an expired order).
const statusChangeSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: ObjectId, ref: 'User' },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

// The chosen shipping method and its price at that moment (a copy, like the items).
const orderShippingSchema = new mongoose.Schema(
  {
    method: { type: ObjectId, ref: 'ShippingMethod', required: true },
    name: { type: String, required: true },
    priceCents: wholeCents(),
  },
  { _id: false },
);

// Where it goes: a copy of the chosen Address, so editing or deleting that address later
// does not change where a past order was sent.
const orderAddressSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    line1: { type: String, required: true },
    line2: { type: String },
    city: { type: String, required: true },
    postalCode: { type: String, required: true },
    country: { type: String, required: true },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    // CB-1042: the number people say aloud (see modules/counters).
    number: { type: String, required: true, unique: true },
    // The account the order belongs to. Empty for a guest order until the guest logs in with the
    // same (proven) email: then the order joins the account (Order.claimGuestOrders).
    customer: { type: ObjectId, ref: 'User' },
    guest: { type: orderGuestSchema },
    items: {
      type: [orderItemSchema],
      validate: { validator: (items) => items.length > 0, message: 'An order needs at least one item' },
    },
    subtotalCents: wholeCents(), // the items
    shipping: { type: orderShippingSchema, required: true },
    shippingAddress: { type: orderAddressSchema, required: true },
    totalCents: wholeCents(), // subtotal + shipping, worked out by the server
    currency: { type: String, default: 'usd' },
    // Money given back so far (refunds that went through). Equal to the total: the order is refunded.
    refundedCents: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, default: 'pending_payment' },
    statusHistory: { type: [statusChangeSchema], default: [] },
    // An unpaid order is cancelled after this moment (the job expire-orders). It starts at
    // settings.orders.unpaidExpireMinutes and moves later while a Stripe payment page is still open.
    payBy: { type: Date },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true },
);

// "My orders" and the CRM list by status, newest first. The last one finds unpaid orders past payBy.
orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ status: 1, payBy: 1 });
// Guest orders waiting for their account, found by email at login.
orderSchema.index({ 'guest.email': 1 }, { partialFilterExpression: { 'guest.email': { $type: 'string' } } });

orderSchema.plugin(toJSONPlugin);

export const OrderCollection = mongoose.model('Order', orderSchema);
