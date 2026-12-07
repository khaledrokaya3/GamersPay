import Decimal from 'decimal.js';
import { DomainError } from '../../shared-kernel/domain-error';
import { ErrorCode } from '../../shared/errors';
import type { GoldKarat } from '../../shared/investments';

export function parseIsaghaHtml(html: string): Record<GoldKarat, string> {
  const karats: GoldKarat[] = [18, 21, 24];
  const result: Partial<Record<GoldKarat, string>> = {};

  for (const karat of karats) {
    // 1. Primary: desktop table row with data-testid="prices-row" and data-unit="<karat>"
    // The first price-figure inside this row is the Sell price (سعر البيع)
    const rowPattern = new RegExp(
      `data-testid=["']prices-row["'][^>]*data-unit=["']${karat}["'][\\s\\S]*?<span[^>]*data-testid=["']price-figure["'][^>]*>([0-9.,]+)<\\/span>`,
      'i',
    );
    const rowMatch = rowPattern.exec(html);

    if (rowMatch && rowMatch[1]) {
      const clean = rowMatch[1].replace(/,/g, '').trim();
      result[karat] = clean;
    } else {
      // 2. Fallback: mobile tile with data-unit="<karat>" and prices-strip__price--sell
      const tilePattern = new RegExp(
        `data-unit=["']${karat}["'][\\s\\S]*?prices-strip__price--sell[\\s\\S]*?<span[^>]*data-testid=["']price-figure["'][^>]*>([0-9.,]+)<\\/span>`,
        'i',
      );
      const tileMatch = tilePattern.exec(html);
      if (tileMatch && tileMatch[1]) {
        const clean = tileMatch[1].replace(/,/g, '').trim();
        result[karat] = clean;
      }
    }

    const val = result[karat];
    if (!val) {
      throw new DomainError(
        ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
        `Failed to parse gold price for ${karat}K from iSagha`,
        502,
      );
    }

    const num = Number(val);
    if (isNaN(num) || num <= 1000 || num >= 200000) {
      throw new DomainError(
        ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
        `Invalid gold price parsed for ${karat}K: ${val}`,
        502,
      );
    }

    // Format to 4 decimal places
    result[karat] = new Decimal(val).toFixed(4);
  }

  return result as Record<GoldKarat, string>;
}

export async function fetchIsaghaGoldPrices(
  customFetch: typeof fetch = fetch,
): Promise<Record<GoldKarat, string>> {
  let response: Response;
  try {
    response = await customFetch('https://market.isagha.com/prices', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (err: unknown) {
    throw new DomainError(
      ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
      `Network error connecting to iSagha: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }

  if (!response.ok) {
    throw new DomainError(
      ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
      `iSagha returned HTTP status ${response.status}`,
      502,
    );
  }

  const html = await response.text();
  return parseIsaghaHtml(html);
}
