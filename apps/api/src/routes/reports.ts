import type { FastifyInstance } from 'fastify';
import { routeSpec } from '../http/route';
import { z } from 'zod';
import { parseBody } from '../http/parse';
import { cairoMonthStart } from '../shared/cairo';

const isoDate = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const rangeSchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    todayFrom: isoDate.optional(),
    todayTo: isoDate.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.from && value.to && value.from > value.to)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['from'], message: 'Invalid period' });
    if (
      Boolean(value.todayFrom) !== Boolean(value.todayTo) ||
      (value.todayFrom && value.todayTo && value.todayFrom > value.todayTo)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['todayFrom'],
        message: 'Both day bounds are required in order',
      });
  });

export async function registerReportRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/reports/dashboard',
    routeSpec({
      tag: 'reports',
      summary: 'Dashboard totals',
      description: 'Query: from, to, todayFrom, todayTo (ISO instants).',
    }),
    (request) => {
      const range = periodRange(request.query);
      return app.ctx.reports.dashboard(range.from, range.to, range.todayFrom, range.todayTo);
    },
  );

  app.get(
    '/reports/full',
    routeSpec({
      tag: 'reports',
      summary: 'Full report for the home page',
      description: 'Query: from, to, todayFrom, todayTo (ISO instants).',
    }),
    (request) => {
      const range = periodRange(request.query);
      return app.ctx.reports.full(range.from, range.to, range.todayFrom, range.todayTo);
    },
  );

  app.get(
    '/reports/capital',
    routeSpec({
      tag: 'reports',
      summary: 'Total capital and assets breakdown',
    }),
    () => app.ctx.reports.capitalSummary(),
  );

  app.get(
    '/reports/capital/day',
    routeSpec({
      tag: 'reports',
      summary: 'Daily capital profit/expense ledger',
      description: 'Query: from, to (ISO instants)',
    }),
    (request) => {
      const range = periodRange(request.query);
      return app.ctx.reports.capitalDailyLedger(range.from, range.to);
    },
  );
}

function periodRange(query: unknown) {
  const value = parseBody(rangeSchema, query);
  const end = value.to ?? new Date();
  const start = value.from ?? cairoMonthStart(end);
  parseBody(z.boolean().refine(Boolean), start <= end);
  return { from: start, to: end, todayFrom: value.todayFrom, todayTo: value.todayTo };
}
