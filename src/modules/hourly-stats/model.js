import { BaseModel } from '../../lib/BaseModel.js';
import { DAY_MS, HOUR_MS, hourStart } from '../../lib/hours.js';
import { badRequest } from '../../lib/errors.js';
import { OrderCollection } from '../orders/schema.js';
import { settings } from '../settings/model.js';
import { TransactionCollection } from '../transactions/schema.js';
import { UserCollection } from '../users/schema.js';
import { HourlyStatCollection } from './schema.js';

// The numbers an hour (and a period) adds up.
const COUNTS = ['paymentsCents', 'payments', 'refundsCents', 'refunds', 'netCents', 'ordersPlaced', 'newCustomers'];

// The shop's numbers per UTC hour, and the sales report over a period built from them.
//   GET /api/v1/reports/sales?from=2026-11-30T22:00:00Z&to=2026-12-07T22:00:00Z   (staff)
// The record of an hour grows while things happen (recordPayment, recordRefund, recordOrder,
// recordCustomer, called by those modules right after the change is certain), so a report is up to
// the second and nothing runs on a timer. The server knows no time zones: it answers with UTC hours
// and the browser adds them up into the viewer's own days.
//
// The orders, transactions and users modules call this one, so it reads their collections directly
// (schema.js files) instead of importing their models: no import cycle.
export class HourlyStat extends BaseModel {
  static schema = HourlyStatCollection;
  static required = ['hour'];

  // ---------- Written as things happen ----------

  // A payment went through. Counts the money, its provider, and what the order's items were.
  // order is optional: without it the order is read.
  static async recordPayment(payment, order) {
    order ??= await OrderCollection.findById(payment.order, { items: 1 }).lean();
    const cents = payment.amountCents;
    const inc = { paymentsCents: cents, payments: 1, netCents: cents, [`byProvider.${payment.provider}`]: cents };
    const set = {};
    for (const item of order?.items ?? []) {
      const key = `products.${item.product}`;
      inc[`${key}.quantity`] = (inc[`${key}.quantity`] ?? 0) + item.quantity;
      inc[`${key}.salesCents`] = (inc[`${key}.salesCents`] ?? 0) + item.unitPriceCents * item.quantity;
      set[`${key}.name`] = item.name;
    }
    await HourlyStat.#add(payment.settledAt, inc, set);
  }

  // A refund went through: money out, counted in the hour it was made.
  static async recordRefund(refund) {
    await HourlyStat.#add(refund.settledAt, { refundsCents: refund.amountCents, refunds: 1, netCents: -refund.amountCents });
  }

  static async recordOrder(order) {
    await HourlyStat.#add(order.createdAt, { ordersPlaced: 1 });
  }

  // A new customer (an account or a guest of a checkout); staff accounts are not counted.
  static async recordCustomer(user) {
    if (user.role === 'customer') await HourlyStat.#add(user.createdAt, { newCustomers: 1 });
  }

  // One atomic $inc on the hour's record, created by the first event of the hour (upsert). Never
  // throws: a number that failed to count must not fail the payment or the order. The change itself
  // is already saved, so `npm run stats:recount` can put a lost count back.
  static async #add(at, inc, set = {}) {
    const hour = hourStart(at ?? new Date());
    try {
      await HourlyStat.updateOne({ hour }, { $inc: inc, ...(Object.keys(set).length ? { $set: set } : {}) }, { upsert: true });
    } catch (err) {
      console.error(`Sales numbers of ${hour.toISOString()} were not counted (${Object.keys(inc).join(', ')}): ${err.message}`);
    }
  }

  // ---------- Counted again from the data ----------

  // Rebuilds the finished hours in [from, to) from the transactions, orders and users: the records
  // there are replaced by what the data says. For old data (migration step hourly-stats-from-history)
  // and for repairs. Finished hours only: events only ever add to the current hour (a payment's
  // settledAt is the moment it went through), so replacing earlier hours races with nothing.
  // Returns how many hours had something.
  static async recount(from, to = new Date()) {
    from = hourStart(from);
    const current = hourStart(new Date());
    to = hourStart(to) < current ? hourStart(to) : current;
    if (from >= to) return 0;
    const rows = await measure(from, to);
    await HourlyStat.deleteMany({ hour: { $gte: from, $lt: to } });
    await HourlyStat.bulkWrite(rows.map((row) => ({ insertOne: { document: row } })));
    return rows.length;
  }

  // The first moment anything was recorded (an order, a user, a payment), or null.
  static async firstEvent() {
    const [order, user, money] = await Promise.all([
      OrderCollection.findOne({}, { createdAt: 1 }).sort({ createdAt: 1 }).lean(),
      UserCollection.findOne({}, { createdAt: 1 }).sort({ createdAt: 1 }).lean(),
      TransactionCollection.findOne({ settledAt: { $ne: null } }, { settledAt: 1 }).sort({ settledAt: 1 }).lean(),
    ]);
    const moments = [order?.createdAt, user?.createdAt, money?.settledAt].filter(Boolean);
    return moments.length ? new Date(Math.min(...moments)) : null;
  }

  // ---------- The report ----------

  // The sales report for [from, to): the hours that had something, the totals, and the best sellers.
  // Both ends go down to a whole hour (a zone half an hour off UTC gets days that start at the hour
  // before its midnight); to is the end of the current hour at the latest; from defaults to 30 days
  // before to; the period is at most settings.reports.maxDays days.
  static async report({ from, to } = {}) {
    const latest = new Date(hourStart(new Date()).getTime() + HOUR_MS);
    to = !to || to > latest ? latest : hourStart(to);
    from = from ? hourStart(from) : new Date(to.getTime() - 30 * DAY_MS);
    if (from >= to || to - from > settings.reports.maxDays * DAY_MS) {
      throw badRequest(settings.message('reportPeriodWrong', { max: settings.reports.maxDays }));
    }

    const rows = await HourlyStat.aggregate([{ $match: { hour: { $gte: from, $lt: to } } }, { $sort: { hour: 1 } }]);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      totals: totalsOf(rows),
      hours: rows.map(({ hour, byProvider, ...row }) => ({ at: hour.toISOString(), ...Object.fromEntries(COUNTS.map((key) => [key, row[key] ?? 0])), byProvider: byProvider ?? {} })),
      products: topProducts(rows.map((row) => row.products)),
    };
  }
}

// Counts every hour in [from, to) from the data, in four aggregations for the whole span. Returns
// the hours that had something, shaped like the records.
async function measure(from, to) {
  const within = { $gte: from, $lt: to };
  const hourOf = (field) => ({ $dateTrunc: { date: field, unit: 'hour' } });
  const [money, products, orders, customers] = await Promise.all([
    TransactionCollection.aggregate([
      { $match: { status: 'succeeded', settledAt: within } },
      { $group: { _id: { hour: hourOf('$settledAt'), type: '$type', provider: '$provider' }, cents: { $sum: '$amountCents' }, count: { $sum: 1 } } },
    ]),
    TransactionCollection.aggregate([
      { $match: { type: 'payment', status: 'succeeded', settledAt: within } },
      { $lookup: { from: OrderCollection.collection.name, localField: 'order', foreignField: '_id', as: 'order' } },
      { $unwind: '$order' },
      { $unwind: '$order.items' },
      {
        $group: {
          _id: { hour: hourOf('$settledAt'), product: '$order.items.product' },
          name: { $last: '$order.items.name' },
          quantity: { $sum: '$order.items.quantity' },
          salesCents: { $sum: { $multiply: ['$order.items.unitPriceCents', '$order.items.quantity'] } },
        },
      },
    ]),
    OrderCollection.aggregate([{ $match: { createdAt: within } }, { $group: { _id: hourOf('$createdAt'), count: { $sum: 1 } } }]),
    UserCollection.aggregate([{ $match: { role: 'customer', createdAt: within } }, { $group: { _id: hourOf('$createdAt'), count: { $sum: 1 } } }]),
  ]);

  const hours = new Map();
  const rowOf = (hour) => {
    if (!hours.has(hour.getTime())) hours.set(hour.getTime(), { hour, ...Object.fromEntries(COUNTS.map((key) => [key, 0])), byProvider: {}, products: {} });
    return hours.get(hour.getTime());
  };
  for (const { _id, cents, count } of money) {
    const row = rowOf(_id.hour);
    if (_id.type === 'payment') {
      row.paymentsCents += cents;
      row.payments += count;
      row.byProvider[_id.provider] = (row.byProvider[_id.provider] ?? 0) + cents;
    } else {
      row.refundsCents += cents;
      row.refunds += count;
    }
    row.netCents = row.paymentsCents - row.refundsCents;
  }
  for (const { _id, name, quantity, salesCents } of products) rowOf(_id.hour).products[String(_id.product)] = { name, quantity, salesCents };
  for (const { _id, count } of orders) rowOf(_id).ordersPlaced = count;
  for (const { _id, count } of customers) rowOf(_id).newCustomers = count;
  return [...hours.values()];
}

// The period's totals: the sums of the hours, the money per provider, and the average payment.
function totalsOf(rows) {
  const totals = { ...Object.fromEntries(COUNTS.map((key) => [key, 0])), byProvider: {} };
  for (const row of rows) {
    for (const key of COUNTS) totals[key] += row[key] ?? 0;
    for (const [provider, cents] of Object.entries(row.byProvider ?? {})) totals.byProvider[provider] = (totals.byProvider[provider] ?? 0) + cents;
  }
  totals.averagePaymentCents = totals.payments ? Math.round(totals.paymentsCents / totals.payments) : 0;
  return totals;
}

// The hours' products ({ id: { name, quantity, salesCents } }) summed per product, biggest sales first.
function topProducts(perHour) {
  const byProduct = {};
  for (const products of perHour) {
    for (const [product, line] of Object.entries(products ?? {})) {
      byProduct[product] ??= { product, name: line.name, quantity: 0, salesCents: 0 };
      byProduct[product].name = line.name ?? byProduct[product].name;
      byProduct[product].quantity += line.quantity ?? 0;
      byProduct[product].salesCents += line.salesCents ?? 0;
    }
  }
  return Object.values(byProduct)
    .sort((a, b) => b.salesCents - a.salesCents || a.product.localeCompare(b.product))
    .slice(0, settings.reports.topProducts);
}
