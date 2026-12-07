import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../http/parse';
import { routeId, routeSpec, requireUser } from '../http/route';
import { readUpload } from '../http/upload';
import { debtCurrencySchema, moneyStringSchema, saleCurrencySchema } from '../shared';

function actor(request: FastifyRequest, userId: string) {
  return {
    userId,
    ipAddress: request.ip || null,
  };
}

const money = moneyStringSchema;
const operationId = z.string().min(1).max(64).optional();

const categoryBody = z
  .object({
    nameAr: z.string().max(200).default(''),
    nameEn: z.string().max(200).default(''),
    type: z.enum(['income', 'expense']),
    color: z.string().max(16).default('#0c6b4d'),
    icon: z.string().max(64).default('circle'),
  })
  .strict();

const categoryPatch = z
  .object({
    nameAr: z.string().max(200).optional(),
    nameEn: z.string().max(200).optional(),
    color: z.string().max(16).optional(),
    icon: z.string().max(64).optional(),
  })
  .strict();

const transactionBody = z
  .object({
    type: z.enum(['income', 'expense']),
    amount: money,
    currency: saleCurrencySchema.optional().default('USD'),
    date: z.string().min(4).optional(),
    categoryId: z.string().uuid(),
    note: z.string().max(2000).nullable().optional(),
    contactId: z.string().uuid().nullable().optional(),
    contactName: z.string().max(200).nullable().optional(),
    isPersonal: z.boolean().optional().default(false),
    operationId: z.string().min(1).max(64).optional(),
  })
  .strict();

const transactionPatch = z
  .object({
    type: z.enum(['income', 'expense']).optional(),
    amount: money.optional(),
    currency: saleCurrencySchema.optional(),
    date: z.string().min(4).optional(),
    categoryId: z.string().uuid().optional(),
    note: z.string().max(2000).nullable().optional(),
    isPersonal: z.boolean().optional(),
    operationId,
  })
  .strict();

const debtBody = z
  .object({
    direction: z.enum(['Lent', 'Borrowed']),
    personName: z.string().trim().max(200).nullable().optional(),
    contactId: z.string().uuid().nullable().optional(),
    saveContact: z.boolean().optional(),
    principal: money,
    currency: debtCurrencySchema.optional().default('USD'),
    date: z.string().min(4).optional(),
    dueDate: z.string().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    isPersonal: z.boolean().optional().default(false),
    operationId: z.string().min(1).max(64).optional(),
  })
  .strict()
  .refine((body) => Boolean(body.contactId || body.personName?.trim()), {
    path: ['personName'],
    message: 'Person is required',
  });

const debtPatch = z
  .object({
    direction: z.enum(['Lent', 'Borrowed']).optional(),
    personName: z.string().trim().min(1).max(200).optional(),
    principal: money.optional(),
    currency: debtCurrencySchema.optional(),
    date: z.string().min(4).optional(),
    dueDate: z.string().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    isPersonal: z.boolean().optional(),
    operationId,
  })
  .strict();

const paymentBody = z
  .object({
    amount: money,
    date: z.string().min(4).optional(),
    note: z.string().max(2000).nullable().optional(),
    operationId: z.string().min(1).max(64).optional(),
  })
  .strict();

const ruleBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    amount: money,
    currency: saleCurrencySchema.optional().default('USD'),
    amountIsEstimate: z.boolean().default(false),
    categoryId: z.string().uuid(),
    frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(36).default(1),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    reminderDaysBefore: z.number().int().min(0).max(60).default(1),
    autoCreate: z.boolean().default(true),
    isPersonal: z.boolean().optional().default(false),
  })
  .strict();

const rulePatch = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    amount: money.optional(),
    currency: saleCurrencySchema.optional(),
    categoryId: z.string().uuid().optional(),
    frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']).optional(),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    isPersonal: z.boolean().optional(),
  })
  .strict();

export async function registerFinanceRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'finance';

  app.get(`/${tag}/categories`, routeSpec({ tag, summary: 'List categories' }), () =>
    app.ctx.finance.listCategories(),
  );
  app.post(`/${tag}/categories`, routeSpec({ tag, summary: 'Create a category' }), (request) =>
    app.ctx.finance.createCategory(parseBody(categoryBody, request.body)),
  );
  app.patch(`/${tag}/categories/:id`, routeSpec({ tag, summary: 'Update a category' }), (request) =>
    app.ctx.finance.updateCategory(routeId(request.params), parseBody(categoryPatch, request.body)),
  );
  app.post(
    `/${tag}/categories/:id/archive`,
    routeSpec({ tag, summary: 'Archive a category' }),
    (request) => app.ctx.finance.archiveCategory(routeId(request.params)),
  );
  app.get(`/${tag}/transactions`, routeSpec({ tag, summary: 'List transactions' }), () =>
    app.ctx.finance.listTransactions(),
  );
  app.post(
    `/${tag}/transactions`,
    routeSpec({ tag, summary: 'Create a transaction' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.finance.createTransaction(
        parseBody(transactionBody, request.body),
        actor(request, user.userId),
      );
    },
  );
  app.patch(
    `/${tag}/transactions/:id`,
    routeSpec({ tag, summary: 'Update a transaction' }),
    (request) =>
      app.ctx.finance.updateTransaction(
        routeId(request.params),
        parseBody(transactionPatch, request.body),
      ),
  );
  app.post(
    `/${tag}/transactions/:id/void`,
    routeSpec({ tag, summary: 'Void a transaction' }),
    (request) =>
      app.ctx.finance.voidTransaction(
        routeId(request.params),
        parseBody(z.object({ operationId }).strict(), request.body ?? {}).operationId,
      ),
  );
  app.post(
    `/${tag}/transactions/:id/attachments`,
    routeSpec({ tag, summary: 'Attach a file to a transaction' }),
    async (request) => {
      const file = await readUpload(request);
      if (!file) {
        return app.ctx.finance.addAttachment(routeId(request.params), {
          originalname: '',
          mimetype: '',
          size: 0,
          buffer: Buffer.alloc(0),
        });
      }
      return app.ctx.finance.addAttachment(routeId(request.params), {
        originalname: file.originalname,
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer,
      });
    },
  );
  app.get(
    `/${tag}/attachments/:id`,
    routeSpec({ tag, summary: 'Open an attachment' }),
    async (request, reply) => {
      const file = await app.ctx.finance.openAttachment(routeId(request.params));
      const fallback = file.fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '') || 'file';
      const encoded = encodeURIComponent(file.fileName).replace(
        /['()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      return reply
        .type(file.mimeType)
        .header(
          'content-disposition',
          `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`,
        )
        .send(file.stream);
    },
  );

  app.get(`/${tag}/debts`, routeSpec({ tag, summary: 'List debts' }), () =>
    app.ctx.finance.listDebts(),
  );
  app.post(`/${tag}/debts`, routeSpec({ tag, summary: 'Create a debt' }), (request) => {
    const user = requireUser(request);
    return app.ctx.finance.createDebt(
      parseBody(debtBody, request.body),
      actor(request, user.userId),
    );
  });
  app.patch(`/${tag}/debts/:id`, routeSpec({ tag, summary: 'Update a debt' }), (request) =>
    app.ctx.finance.updateDebt(routeId(request.params), parseBody(debtPatch, request.body)),
  );
  app.post(`/${tag}/debts/:id/archive`, routeSpec({ tag, summary: 'Archive a debt' }), (request) =>
    app.ctx.finance.archiveDebt(routeId(request.params)),
  );
  app.post(
    `/${tag}/debts/:id/payments`,
    routeSpec({ tag, summary: 'Record a debt payment' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.finance.addDebtPayment(
        routeId(request.params),
        parseBody(paymentBody, request.body),
        actor(request, user.userId),
      );
    },
  );
  app.post(
    `/${tag}/debts/:id/write-off`,
    routeSpec({ tag, summary: 'Write off a debt' }),
    (request) => app.ctx.finance.writeOff(routeId(request.params)),
  );

  app.get(`/${tag}/bills`, routeSpec({ tag, summary: 'List bill occurrences' }), () =>
    app.ctx.finance.listBills(),
  );
  app.get(`/${tag}/bill-rules`, routeSpec({ tag, summary: 'List bill rules' }), () =>
    app.ctx.finance.listRules(),
  );
  app.post(`/${tag}/bill-rules`, routeSpec({ tag, summary: 'Create a bill rule' }), (request) =>
    app.ctx.finance.createRule(parseBody(ruleBody, request.body)),
  );
  app.patch(
    `/${tag}/bill-rules/:id`,
    routeSpec({ tag, summary: 'Update a bill rule' }),
    (request) =>
      app.ctx.finance.updateRule(routeId(request.params), parseBody(rulePatch, request.body)),
  );
  app.post(
    `/${tag}/bill-rules/:id/archive`,
    routeSpec({ tag, summary: 'Archive a bill rule' }),
    (request) => app.ctx.finance.archiveRule(routeId(request.params)),
  );
  app.post(
    `/${tag}/bills/:id/pay`,
    routeSpec({ tag, summary: 'Pay a bill occurrence' }),
    (request) => {
      const body = parseBody(
        z
          .object({
            amount: money,
            date: z.string().min(4),
            operationId: z.string().min(1).max(64).optional(),
          })
          .strict(),
        request.body,
      );
      return app.ctx.finance.payOccurrence(
        routeId(request.params),
        body.amount,
        body.date,
        body.operationId,
      );
    },
  );
  app.post(
    `/${tag}/bills/:id/skip`,
    routeSpec({ tag, summary: 'Skip a bill occurrence' }),
    (request) => app.ctx.finance.skipOccurrence(routeId(request.params)),
  );
}
