import type { CatalogTreeDto, FulfillmentKind } from '../../contract/commerce';

export function catalogForOrderKind(
  tree: CatalogTreeDto,
  kind: FulfillmentKind,
  sharedStock: ReadonlyArray<{
    productId: string | null;
    available: number;
    active?: boolean;
  }> = [],
): CatalogTreeDto {
  const activeStock = sharedStock.filter((pkg) => pkg.productId && pkg.active !== false);
  const inactiveStockIds = new Set(
    sharedStock
      .filter((pkg) => pkg.productId && pkg.active === false)
      .map((pkg) => pkg.productId!.toLowerCase()),
  );
  const counts = new Map(activeStock.map((pkg) => [pkg.productId!.toLowerCase(), pkg.available]));
  return {
    games: tree.games
      .map((game) => ({
        ...game,
        subcategories: game.subcategories
          .filter((sub) => sub.fulfillmentKind === kind)
          .map((sub) => ({
            ...sub,
            products: sub.products
              .filter(
                (product) =>
                  product.active !== false && !inactiveStockIds.has(product.id.toLowerCase()),
              )
              .map((product) => {
                const available = counts.get(product.id.toLowerCase());
                return available === undefined ? product : { ...product, stockCount: available };
              }),
          })),
      }))
      .filter((game) => game.subcategories.length > 0),
  };
}

export function orderSectionPath(kind: FulfillmentKind): string {
  return kind === 'TopUp' ? '/topups' : '/cards';
}

export function orderCreatePath(kind: FulfillmentKind, instant = false): string {
  return `${orderSectionPath(kind)}/new${kind === 'Cards' && instant ? '?instant=1' : ''}`;
}

export function orderDetailPath(kind: FulfillmentKind, orderId: string): string {
  return `${orderSectionPath(kind)}/${encodeURIComponent(orderId)}`;
}

export function legacyOrdersPath(search: string): string {
  const params = new URLSearchParams(search);
  const kind: FulfillmentKind = params.get('kind') === 'TopUp' ? 'TopUp' : 'Cards';
  return params.get('create') === '1'
    ? orderCreatePath(kind, params.get('instant') === '1')
    : orderSectionPath(kind);
}

export function shiftOrderDay(day: string, offset: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + offset)).toISOString().slice(0, 10);
}

export function orderDayBounds(day: string): { from: string; to: string } {
  const [year, month, date] = day.split('-').map(Number);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const utcCalendar = (y: number, m: number, d: number) => {
    const value = new Date(0);
    value.setUTCFullYear(y, m - 1, d);
    value.setUTCHours(0, 0, 0, 0);
    return value.getTime();
  };
  const wallEpoch = (instant: Date) => {
    const values = new Map(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
    return (
      utcCalendar(
        Number(values.get('year')),
        Number(values.get('month')),
        Number(values.get('day')),
      ) +
      Number(values.get('hour')) * 3600_000 +
      Number(values.get('minute')) * 60_000 +
      Number(values.get('second')) * 1000
    );
  };
  const resolve = (wall: number) => {
    const offsets = new Set<number>();
    for (let hours = -36; hours <= 36; hours += 6) {
      const sample = wall + hours * 3600_000;
      offsets.add(wallEpoch(new Date(sample)) - sample);
    }
    for (const offset of offsets) {
      const instant = wall - offset;
      if (wallEpoch(new Date(instant)) === wall) return new Date(instant);
    }
    return new Date(wall);
  };
  return {
    from: resolve(utcCalendar(year!, month!, date!)).toISOString(),
    to: resolve(utcCalendar(year!, month!, date! + 1)).toISOString(),
  };
}
