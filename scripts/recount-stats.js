import { config } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db.js';
import { HourlyStat } from '../src/modules/hourly-stats/model.js';

// npm run stats:recount                      every finished hour since the first order, user or payment
// npm run stats:recount -- 2026-12-01T00:00Z  from that moment on
// Rebuilds the hourly sales numbers from the transactions, orders and users. The numbers are
// normally added as things happen; this is the repair for a count that was lost (the database
// refused the $inc after the payment itself was saved). The current hour is left alone.
const db = await connectDb(config.MONGODB_URI);
try {
  const from = process.argv[2] ? new Date(process.argv[2]) : await HourlyStat.firstEvent();
  if (from && Number.isNaN(from.getTime())) throw new Error(`Not a moment: ${process.argv[2]}`);
  console.log(`Database "${db.name}": ${from ? `${await HourlyStat.recount(from)} hours with sales numbers since ${from.toISOString()}` : 'nothing recorded yet'}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
