import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { fetchIsaghaGoldPrices, parseIsaghaHtml } from '../src/modules/investments/isagha-scraper';
import { registerInvestmentRoutes } from '../src/routes/investments';
import { ErrorCode } from '../src/shared/errors';
import { DomainError } from '../src/shared-kernel/domain-error';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import type { Database, Sql } from '../src/db/database';
import type { CurrentSession } from '../src/types/fastify';

const SAMPLE_ISAGHA_HTML = `
<!DOCTYPE html>
<html lang="ar">
<body>
  <table>
    <tr data-testid="prices-row" data-unit="24">
      <td><span data-testid="price-figure" class="tabular-nums">7,040.00</span></td>
      <td><span data-testid="price-figure" class="tabular-nums">7,000.00</span></td>
    </tr>
    <tr data-testid="prices-row" data-unit="21">
      <td><span data-testid="price-figure" class="tabular-nums">6,160.00</span></td>
      <td><span data-testid="price-figure" class="tabular-nums">6,120.00</span></td>
    </tr>
    <tr data-testid="prices-row" data-unit="18">
      <td><span data-testid="price-figure" class="tabular-nums">5,280.00</span></td>
      <td><span data-testid="price-figure" class="tabular-nums">5,240.00</span></td>
    </tr>
  </table>
</body>
</html>
`;

const SAMPLE_FALLBACK_TILE_HTML = `
<div class="prices-strip">
  <div data-unit="24" class="tile">
    <div class="prices-strip__price--sell">
      <span data-testid="price-figure">7055.50</span>
    </div>
  </div>
  <div data-unit="21" class="tile">
    <div class="prices-strip__price--sell">
      <span data-testid="price-figure">6170.25</span>
    </div>
  </div>
  <div data-unit="18" class="tile">
    <div class="prices-strip__price--sell">
      <span data-testid="price-figure">5290.00</span>
    </div>
  </div>
</div>
`;

test('parseIsaghaHtml parses table rows successfully', () => {
  const prices = parseIsaghaHtml(SAMPLE_ISAGHA_HTML);
  assert.equal(prices[18], '5280.0000');
  assert.equal(prices[21], '6160.0000');
  assert.equal(prices[24], '7040.0000');
});

test('parseIsaghaHtml parses fallback mobile tiles successfully', () => {
  const prices = parseIsaghaHtml(SAMPLE_FALLBACK_TILE_HTML);
  assert.equal(prices[18], '5290.0000');
  assert.equal(prices[21], '6170.2500');
  assert.equal(prices[24], '7055.5000');
});

test('parseIsaghaHtml throws DomainError when karat is missing', () => {
  const incompleteHtml = `
    <tr data-testid="prices-row" data-unit="21">
      <td><span data-testid="price-figure">6160.00</span></td>
    </tr>
  `;
  assert.throws(
    () => parseIsaghaHtml(incompleteHtml),
    (err: unknown) => {
      if (err instanceof DomainError) {
        assert.equal(err.errorCode, ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE);
        assert.equal(err.statusCode, 502);
        return true;
      }
      return false;
    },
  );
});

test('parseIsaghaHtml throws DomainError when price is out of range', () => {
  const invalidPriceHtml = `
    <tr data-testid="prices-row" data-unit="24">
      <td><span data-testid="price-figure">500.00</span></td>
    </tr>
    <tr data-testid="prices-row" data-unit="21">
      <td><span data-testid="price-figure">6160.00</span></td>
    </tr>
    <tr data-testid="prices-row" data-unit="18">
      <td><span data-testid="price-figure">5280.00</span></td>
    </tr>
  `;
  assert.throws(
    () => parseIsaghaHtml(invalidPriceHtml),
    (err: unknown) => {
      if (err instanceof DomainError) {
        assert.equal(err.errorCode, ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE);
        return true;
      }
      return false;
    },
  );
});

test('fetchIsaghaGoldPrices with custom fetch handles success and error', async () => {
  const mockSuccessFetch = (async () =>
    new Response(SAMPLE_ISAGHA_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })) as unknown as typeof fetch;

  const prices = await fetchIsaghaGoldPrices(mockSuccessFetch);
  assert.equal(prices[21], '6160.0000');

  const mockErrorFetch = (async () =>
    new Response('Internal Server Error', {
      status: 500,
    })) as unknown as typeof fetch;

  await assert.rejects(
    async () => fetchIsaghaGoldPrices(mockErrorFetch),
    (err: unknown) => {
      if (err instanceof DomainError) {
        assert.equal(err.errorCode, ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE);
        return true;
      }
      return false;
    },
  );
});

test('POST /investments/gold-prices/sync-isagha is routed correctly', async () => {
  const app = Fastify();
  let syncCalled = false;
  app.addHook('onRequest', async (req) => {
    Object.assign(req, {
      currentUser: { userId: 'test-user-id', role: 'owner' } as CurrentSession,
    });
  });

  app.decorate('ctx', {
    investments: {
      syncGoldPricesFromIsagha: async () => {
        syncCalled = true;
        return [
          {
            id: 'sync-1',
            karat: 18,
            pricePerGram: '5280.0000',
            effectiveAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          },
          {
            id: 'sync-2',
            karat: 21,
            pricePerGram: '6160.0000',
            effectiveAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          },
          {
            id: 'sync-3',
            karat: 24,
            pricePerGram: '7040.0000',
            effectiveAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          },
        ];
      },
    },
  });

  await registerInvestmentRoutes(app);

  const res = await app.inject({
    method: 'POST',
    url: '/investments/gold-prices/sync-isagha',
  });

  assert.equal(res.statusCode, 200);
  assert.equal(syncCalled, true);
  const data = JSON.parse(res.payload);
  assert.equal(data.length, 3);
  assert.equal(data[1].pricePerGram, '6160.0000');
});

test('syncGoldPricesFromIsagha updates prices and revalues active digital gold positions', async () => {
  const executedStatements: string[] = [];
  const execParams: Array<Record<string, unknown> | undefined> = [];

  const mockDb = {
    transaction: async <T>(fn: (tx: Sql) => Promise<T>): Promise<T> => fn(mockDb as unknown as Sql),
    one: async <T>(query: string, params?: Record<string, unknown>): Promise<T | null> => {
      if (query.includes('sp_getapplock')) {
        return { result: 0 } as T;
      }
      if (query.includes('FROM dbo.investment_gold_prices')) {
        if (params?.karat === 21) {
          return {
            id: 'existing-21-id',
            karat: 21,
            pricePerGram: '6000.0000',
            effectiveAt: new Date(),
            createdAt: new Date(),
          } as T;
        }
        return null;
      }
      return null;
    },
    query: async <T>(query: string, params?: Record<string, unknown>): Promise<T[]> => {
      if (query.includes('gold_funds')) {
        if (params?.karat === 21) {
          return [
            {
              id: 'gold-pos-1',
              weightGrams: '10.00000000',
              balance: '60000.0000',
              pendingProfit: '0.0000',
            },
          ] as T[];
        }
        return [];
      }
      return [];
    },
    exec: async (query: string, params?: Record<string, unknown>): Promise<number> => {
      executedStatements.push(query);
      execParams.push(params);
      return 1;
    },
  };

  const service = new InvestmentsService(mockDb as unknown as Database);
  const mockScraper = async () => ({
    18: '5280.0000',
    21: '6160.0000',
    24: '7040.0000',
  });

  const results = await service.syncGoldPricesFromIsagha(
    { userId: 'owner-id', ipAddress: '127.0.0.1' },
    mockScraper,
  );

  assert.equal(results.length, 3);
  assert.equal(results.find((r) => r.karat === 21)?.pricePerGram, '6160.0000');

  // Verify that an UPDATE was executed for the 21K position revaluing to 10g * 6160 = 61600.0000
  const updateExec = execParams.find(
    (p) => p && p.id === 'gold-pos-1' && p.newBalance === '61600.0000',
  );
  assert.ok(updateExec, 'Expected gold position 1 to be revalued to 61600.0000');
});
