import type { FastifyInstance, FastifyRequest } from 'fastify';
import { clientIp } from '../common/http/client-meta.js';
import { parseBody } from '../http/parse.js';
import { requireUser, routeSpec } from '../http/route.js';
import type { Actor } from '../shared/commerce.js';
import {
  entryModeBalancesDraftSchema,
  entryModeEgpLotDraftSchema,
  entryModeStockDraftInputSchema,
  entryModeDebtDraftSchema,
  entryModeBillDraftSchema,
  entryModeInvestmentDraftSchema,
  entryModePackageCostInputSchema,
  entryModeSectionConfirmationSchema,
  goLiveInputSchema,
} from '../shared/entry-mode.js';

function extractActor(request: FastifyRequest): Actor {
  const user = requireUser(request);
  return {
    userId: user.userId,
    ipAddress: clientIp(request),
  };
}

export async function registerEntryModeRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'entry-mode';

  app.get(
    '/entry-mode/status',
    routeSpec({ tag, summary: 'Get current Entry Mode status and confirmation state' }),
    async () => {
      return app.ctx.entryMode.getStatus();
    },
  );

  app.get(
    '/entry-mode/draft',
    routeSpec({ tag, summary: 'Get all active Entry Mode draft sections' }),
    async () => {
      return app.ctx.entryMode.getDraft();
    },
  );

  // Section GET routes
  app.get(
    '/entry-mode/balances',
    routeSpec({ tag, summary: 'Get draft opening balances and EGP lots' }),
    async () => {
      const draft = await app.ctx.entryMode.getDraft();
      return { balances: draft.balances, egpLots: draft.egpLots };
    },
  );

  app.get('/entry-mode/stock', routeSpec({ tag, summary: 'Get draft stock items' }), async () => {
    const draft = await app.ctx.entryMode.getDraft();
    return { items: draft.stock };
  });

  app.get('/entry-mode/debts', routeSpec({ tag, summary: 'Get draft debts' }), async () => {
    const draft = await app.ctx.entryMode.getDraft();
    return { debts: draft.debts };
  });

  app.get('/entry-mode/bills', routeSpec({ tag, summary: 'Get draft bills' }), async () => {
    const draft = await app.ctx.entryMode.getDraft();
    return { bills: draft.bills };
  });

  app.get(
    '/entry-mode/investments',
    routeSpec({ tag, summary: 'Get draft investments' }),
    async () => {
      const draft = await app.ctx.entryMode.getDraft();
      return { investments: draft.investments };
    },
  );

  app.get('/entry-mode/bot', routeSpec({ tag, summary: 'Get draft bot balances' }), async () => {
    const draft = await app.ctx.entryMode.getDraft();
    return {
      startWithoutBot: draft.balances?.startWithoutBot ?? false,
      botUnspentUsd: draft.balances?.botUnspentUsd ?? null,
      botUnspentEgp: draft.balances?.botUnspentEgp ?? null,
    };
  });

  // Balances PUT handlers (supporting both /entry-mode/balances and /entry-mode/draft/balances)
  const handleUpdateBalances = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeBalancesDraftSchema, request.body);
    return app.ctx.entryMode.updateDraftBalances(
      body,
      actor,
      request.body as Record<string, unknown>,
    );
  };
  app.put(
    '/entry-mode/balances',
    routeSpec({ tag, summary: 'Update draft opening balances' }),
    handleUpdateBalances,
  );
  app.put(
    '/entry-mode/draft/balances',
    routeSpec({ tag, summary: 'Update draft opening balances (legacy)' }),
    handleUpdateBalances,
  );
  app.put(
    '/entry-mode/bot',
    routeSpec({ tag, summary: 'Update draft opening bot balances' }),
    handleUpdateBalances,
  );
  app.put(
    '/entry-mode/draft/bot',
    routeSpec({ tag, summary: 'Update draft opening bot balances (legacy)' }),
    handleUpdateBalances,
  );

  // EGP Lots handlers
  const handleAddEgpLot = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeEgpLotDraftSchema, request.body);
    return app.ctx.entryMode.addEgpLot(body, actor);
  };
  app.post(
    '/entry-mode/egp-lots',
    routeSpec({ tag, summary: 'Add an opening EGP lot to draft' }),
    handleAddEgpLot,
  );
  app.post(
    '/entry-mode/draft/egp-lots',
    routeSpec({ tag, summary: 'Add an opening EGP lot to draft (legacy)' }),
    handleAddEgpLot,
  );

  const handleDeleteEgpLot = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { id } = request.params as { id: string };
    return app.ctx.entryMode.deleteEgpLot(id, actor);
  };
  app.delete(
    '/entry-mode/egp-lots/:id',
    routeSpec({ tag, summary: 'Delete an opening EGP lot from draft' }),
    handleDeleteEgpLot,
  );
  app.delete(
    '/entry-mode/draft/egp-lots/:id',
    routeSpec({ tag, summary: 'Delete an opening EGP lot from draft (legacy)' }),
    handleDeleteEgpLot,
  );

  // Stock handlers
  const handleAddStock = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeStockDraftInputSchema, request.body);
    return app.ctx.entryMode.addStockDraft(body, actor);
  };
  app.post(
    '/entry-mode/stock',
    routeSpec({ tag, summary: 'Add pre-owned codes to draft stock' }),
    handleAddStock,
  );
  app.post(
    '/entry-mode/draft/stock',
    routeSpec({ tag, summary: 'Add pre-owned codes to draft stock (legacy)' }),
    handleAddStock,
  );

  const handleDeleteStock = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { id } = request.params as { id: string };
    return app.ctx.entryMode.deleteStockDraft(id, actor);
  };
  app.delete(
    '/entry-mode/stock/:id',
    routeSpec({ tag, summary: 'Delete a single code from draft stock' }),
    handleDeleteStock,
  );
  app.delete(
    '/entry-mode/draft/stock/:id',
    routeSpec({ tag, summary: 'Delete a single code from draft stock (legacy)' }),
    handleDeleteStock,
  );

  const handleDeleteStockBatch = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { batchOperationId } = request.params as { batchOperationId: string };
    return app.ctx.entryMode.deleteStockDraftBatch(batchOperationId, actor);
  };
  app.delete(
    '/entry-mode/stock/batch/:batchOperationId',
    routeSpec({ tag, summary: 'Delete an entire batch of draft stock codes' }),
    handleDeleteStockBatch,
  );
  app.delete(
    '/entry-mode/draft/stock/batch/:batchOperationId',
    routeSpec({ tag, summary: 'Delete an entire batch of draft stock codes (legacy)' }),
    handleDeleteStockBatch,
  );

  app.get(
    '/entry-mode/stock/packages',
    routeSpec({
      tag,
      summary: 'Get GearUp bot packages with available stock counts and acquisition costs',
    }),
    async () => {
      return app.ctx.entryMode.getStockPackages();
    },
  );

  app.put(
    '/entry-mode/stock/packages/:packageId/cost',
    routeSpec({
      tag,
      summary: 'Set acquisition cost per code for available cards of a GearUp package',
    }),
    async (request) => {
      const actor = extractActor(request);
      const { packageId } = request.params as { packageId: string };
      const body = parseBody(entryModePackageCostInputSchema, request.body);
      return app.ctx.entryMode.updatePackageCost(packageId, body, actor);
    },
  );

  // Debts handlers
  const handleAddDebt = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeDebtDraftSchema, request.body);
    return app.ctx.entryMode.addDebtDraft(body, actor);
  };
  app.post(
    '/entry-mode/debts',
    routeSpec({ tag, summary: 'Add an opening debt to draft' }),
    handleAddDebt,
  );
  app.post(
    '/entry-mode/draft/debts',
    routeSpec({ tag, summary: 'Add an opening debt to draft (legacy)' }),
    handleAddDebt,
  );

  const handleDeleteDebt = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { id } = request.params as { id: string };
    return app.ctx.entryMode.deleteDebtDraft(id, actor);
  };
  app.delete(
    '/entry-mode/debts/:id',
    routeSpec({ tag, summary: 'Delete an opening debt from draft' }),
    handleDeleteDebt,
  );
  app.delete(
    '/entry-mode/draft/debts/:id',
    routeSpec({ tag, summary: 'Delete an opening debt from draft (legacy)' }),
    handleDeleteDebt,
  );

  // Bills handlers
  const handleAddBill = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeBillDraftSchema, request.body);
    return app.ctx.entryMode.addBillDraft(body, actor);
  };
  app.post(
    '/entry-mode/bills',
    routeSpec({ tag, summary: 'Add an opening bill rule to draft' }),
    handleAddBill,
  );
  app.post(
    '/entry-mode/draft/bills',
    routeSpec({ tag, summary: 'Add an opening bill rule to draft (legacy)' }),
    handleAddBill,
  );

  const handleDeleteBill = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { id } = request.params as { id: string };
    return app.ctx.entryMode.deleteBillDraft(id, actor);
  };
  app.delete(
    '/entry-mode/bills/:id',
    routeSpec({ tag, summary: 'Delete an opening bill rule from draft' }),
    handleDeleteBill,
  );
  app.delete(
    '/entry-mode/draft/bills/:id',
    routeSpec({ tag, summary: 'Delete an opening bill rule from draft (legacy)' }),
    handleDeleteBill,
  );

  // Investments handlers
  const handleAddInvestment = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const body = parseBody(entryModeInvestmentDraftSchema, request.body);
    return app.ctx.entryMode.addInvestmentDraft(body, actor);
  };
  app.post(
    '/entry-mode/investments',
    routeSpec({ tag, summary: 'Add an opening investment to draft' }),
    handleAddInvestment,
  );
  app.post(
    '/entry-mode/draft/investments',
    routeSpec({ tag, summary: 'Add an opening investment to draft (legacy)' }),
    handleAddInvestment,
  );

  const handleDeleteInvestment = async (request: FastifyRequest) => {
    const actor = extractActor(request);
    const { id } = request.params as { id: string };
    return app.ctx.entryMode.deleteInvestmentDraft(id, actor);
  };
  app.delete(
    '/entry-mode/investments/:id',
    routeSpec({ tag, summary: 'Delete an opening investment from draft' }),
    handleDeleteInvestment,
  );
  app.delete(
    '/entry-mode/draft/investments/:id',
    routeSpec({ tag, summary: 'Delete an opening investment from draft (legacy)' }),
    handleDeleteInvestment,
  );

  app.post(
    '/entry-mode/confirm-section',
    routeSpec({ tag, summary: 'Toggle confirmation state for a draft section' }),
    async (request) => {
      const actor = extractActor(request);
      const body = parseBody(entryModeSectionConfirmationSchema, request.body);
      return app.ctx.entryMode.confirmSection(body.section, body.confirmed, actor);
    },
  );

  app.post(
    '/entry-mode/acknowledge-backup',
    routeSpec({ tag, summary: 'Acknowledge backup download prior to Go Live' }),
    async (request) => {
      const actor = extractActor(request);
      return app.ctx.entryMode.acknowledgeBackup(actor);
    },
  );

  app.get(
    '/entry-mode/preview',
    routeSpec({ tag, summary: 'Generate live opening capital preview and HMAC token' }),
    async () => {
      return app.ctx.entryMode.preview();
    },
  );

  app.post(
    '/entry-mode/go-live',
    routeSpec({ tag, summary: 'Execute atomic Go Live cutover' }),
    async (request) => {
      const actor = extractActor(request);
      const body = parseBody(goLiveInputSchema, request.body);
      return app.ctx.entryMode.goLive(body, actor);
    },
  );
}
