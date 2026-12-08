import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record class in model.js works on top of it.

// ---------- HourlyStat ----------

// The shop's numbers for one UTC hour, so a report over a year reads at most 8 760 small records
// instead of going through every transaction and order again. Hours, not days, because the people
// reading the report live in their own time zones: the browser adds the UTC hours up into its own
// days (a Kyiv day is 22:00 to 22:00 UTC in winter).
// Written AT THE MOMENT things happen: a payment or refund that goes through, an order placed, a
// customer created each add ($inc) to the record of the current hour, which is made on the first
// event. No record = nothing happened in that hour. HourlyStat.recount rebuilds hours from the
// transactions, orders and users (old data, or a repair).
const hourlyStatSchema = new mongoose.Schema(
  {
    hour: { type: Date, required: true, unique: true }, // the start of the hour, 2026-12-08T13:00:00Z
    // Money in: payments that went through in that hour, how many, and by whom.
    paymentsCents: { type: Number, default: 0 },
    payments: { type: Number, default: 0 },
    byProvider: { type: mongoose.Schema.Types.Mixed, default: {} }, // { stripe: 4500, manual: 3399 }
    // Money out: refunds that went through in that hour.
    refundsCents: { type: Number, default: 0 },
    refunds: { type: Number, default: 0 },
    netCents: { type: Number, default: 0 }, // payments - refunds
    // Orders placed in that hour (any status later), and new customers (guests too).
    ordersPlaced: { type: Number, default: 0 },
    newCustomers: { type: Number, default: 0 },
    // What the hour's payments paid for, by product id (an object, so one $inc adds to it):
    // { '<productId>': { name, quantity, salesCents } }, by the items of the paid orders.
    products: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: false, minimize: false },
);

hourlyStatSchema.plugin(toJSONPlugin);

export const HourlyStatCollection = mongoose.model('HourlyStat', hourlyStatSchema);
