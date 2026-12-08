import { z } from 'zod';

// A moment with its zone written out: 2026-11-30T22:00:00.000Z or 2026-12-01T00:00:00+02:00.
const moment = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

// GET /api/v1/reports/sales?from=2026-11-30T22:00:00Z&to=2026-12-07T22:00:00Z
// from is included, to is not. Both optional: to = now, from = 30 days before to. The browser sends
// the start of its own first day and the start of the day after its last one.
export const salesReportQuery = z.object({ from: moment.optional(), to: moment.optional() });
