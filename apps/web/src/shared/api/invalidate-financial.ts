import { queryClient } from './client';

/** Refresh every view affected by a financial command, including cancellation corrections. */
export async function invalidateFinancial(): Promise<void> {
  await Promise.all(
    [
      'wallets',
      'investments',
      'investment',
      'wallet-entries',
      'exchange',
      'dashboard',
      'orders',
      'order',
      'order-edit',
      'order-edit-preview',
      'debts',
      'transactions',
      'contacts',
      'contact',
      'catalog',
      'pins',
      'in-stock-count',
      'bot',
    ].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
  );
}

export const invalidateFinancialQueries = invalidateFinancial;
