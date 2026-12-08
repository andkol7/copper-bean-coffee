// UTC hours. The server counts sales per UTC hour and knows no time zones; the browser turns the
// hours into the viewer's own days (a payment at 00:30 in Kyiv is 22:30 UTC the day before: the
// server files it under 22:00 UTC, the Kyiv browser shows it on its own day).

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

// The start of the hour the moment falls in: hourStart(2026-12-01T22:30:15Z) -> 2026-12-01T22:00:00Z.
export function hourStart(date) {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}
