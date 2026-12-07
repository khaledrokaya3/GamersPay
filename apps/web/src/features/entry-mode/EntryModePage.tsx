import { useState, type ComponentType } from 'react';
import Decimal from 'decimal.js';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Wallet,
  Package,
  FileText,
  Calendar,
  TrendingUp,
  Bot,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Trash2,
  Plus,
  Rocket,
  LogOut,
  Languages,
} from 'lucide-react';
import { api, ApiClientError } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { formatAmount } from '../../shared/lib/format';
import { notifySuccess, notifyError } from '../../shared/ui/notify';
import type {
  EntryModeStatusDto,
  EntryModeBalancesDraft,
  EntryModeEgpLotDraft,
  EntryModeStockItemView,
  EntryModeStockPackageDto,
  EntryModeDebtDraft,
  EntryModeBillDraft,
  EntryModeInvestmentDraft,
  EntryModePreviewDto,
  EntryModeSection,
  GoLiveInput,
} from '../../contract/entry-mode';

export function EntryModePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<EntryModeSection | 'preview'>('balances');

  const statusQuery = useQuery({
    queryKey: ['entry-mode-status'],
    queryFn: () => api<EntryModeStatusDto>('/entry-mode/status'),
    refetchInterval: 10_000,
  });

  const previewQuery = useQuery({
    queryKey: ['entry-mode-preview'],
    queryFn: () => api<EntryModePreviewDto>('/entry-mode/preview'),
    refetchInterval: 10_000,
  });

  const confirmSectionMutation = useMutation({
    mutationFn: (vars: { section: EntryModeSection; confirmed: boolean }) =>
      api('/entry-mode/confirm-section', {
        method: 'POST',
        body: vars,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const logoutMutation = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST', auth: false }),
    onSuccess: () => {
      window.location.assign('/');
    },
  });

  const status = statusQuery.data;
  const preview = previewQuery.data;

  const toggleLanguage = () => {
    const next = i18n.language.startsWith('ar') ? 'en' : 'ar';
    void i18n.changeLanguage(next);
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = next;
  };

  const tabs: Array<{
    id: EntryModeSection | 'preview';
    label: string;
    icon: ComponentType<{ className?: string }>;
    confirmed?: boolean;
  }> = [
    {
      id: 'balances',
      label: t('entryMode.tabs.balances'),
      icon: Wallet,
      confirmed: status?.balancesConfirmed,
    },
    {
      id: 'stock',
      label: t('entryMode.tabs.stock'),
      icon: Package,
      confirmed: status?.stockConfirmed,
    },
    {
      id: 'debts',
      label: t('entryMode.tabs.debts'),
      icon: FileText,
      confirmed: status?.debtsConfirmed,
    },
    {
      id: 'bills',
      label: t('entryMode.tabs.bills'),
      icon: Calendar,
      confirmed: status?.billsConfirmed,
    },
    {
      id: 'investments',
      label: t('entryMode.tabs.investments'),
      icon: TrendingUp,
      confirmed: status?.investmentsConfirmed,
    },
    {
      id: 'bot',
      label: t('entryMode.tabs.bot'),
      icon: Bot,
      confirmed: status?.botConfirmed,
    },
    {
      id: 'preview',
      label: t('entryMode.tabs.preview'),
      icon: Rocket,
      confirmed: preview?.canGoLive,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur sticky top-0 z-30 px-4 py-3 sm:px-6">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="h-9 w-9 rounded-xl bg-purple-600/20 border border-purple-500/30 flex items-center justify-center text-purple-400 font-bold text-lg">
              M
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  {t('entryMode.title')}
                </h1>
                <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 font-medium">
                  {t('entryMode.statusDraft')}
                </span>
              </div>
              <p className="text-xs text-slate-400 hidden sm:block">{t('entryMode.subtitle')}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {preview && (
              <div className="hidden md:flex items-center gap-4 bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs">
                <div>
                  <span className="text-slate-400 block">{t('entryMode.totalCapital')}</span>
                  <span className="font-semibold text-emerald-400">
                    ${formatAmount(preview.totalCapitalUsd)}
                  </span>
                </div>
                <div className="border-l border-slate-800 pl-4">
                  <span className="text-slate-400 block">{t('entryMode.openingProfit')}</span>
                  <span className="font-semibold text-slate-200">
                    ${formatAmount(preview.openingProfitUsd)}
                  </span>
                </div>
              </div>
            )}

            <Button
              variant="ghost"
              size="icon"
              onClick={toggleLanguage}
              title="Change Language"
              className="text-slate-400 hover:text-white"
            >
              <Languages className="h-4 w-4" />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              onClick={() => logoutMutation.mutate()}
              title="Logout"
              className="text-slate-400 hover:text-rose-400"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      {/* Tabs Bar */}
      <div className="border-b border-slate-800 bg-slate-900/40 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex items-center gap-1 sm:gap-2 overflow-x-auto py-2 scrollbar-none">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium whitespace-nowrap transition-all cursor-pointer ${
                  isActive
                    ? 'bg-purple-600/20 text-purple-300 border border-purple-500/40 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tab.label}</span>
                {tab.id !== 'preview' && (
                  <span className="ml-1">
                    {tab.confirmed ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-amber-400 inline-block" />
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6">
        {activeTab === 'balances' && (
          <BalancesTab
            confirmed={Boolean(status?.balancesConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'balances', confirmed: val })
            }
          />
        )}
        {activeTab === 'stock' && (
          <StockTab
            confirmed={Boolean(status?.stockConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'stock', confirmed: val })
            }
          />
        )}
        {activeTab === 'debts' && (
          <DebtsTab
            confirmed={Boolean(status?.debtsConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'debts', confirmed: val })
            }
          />
        )}
        {activeTab === 'bills' && (
          <BillsTab
            confirmed={Boolean(status?.billsConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'bills', confirmed: val })
            }
          />
        )}
        {activeTab === 'investments' && (
          <InvestmentsTab
            confirmed={Boolean(status?.investmentsConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'investments', confirmed: val })
            }
          />
        )}
        {activeTab === 'bot' && (
          <BotTab
            confirmed={Boolean(status?.botConfirmed)}
            onToggleConfirm={(val) =>
              confirmSectionMutation.mutate({ section: 'bot', confirmed: val })
            }
          />
        )}
        {activeTab === 'preview' && <PreviewAndGoLiveTab onGoLiveSuccess={() => navigate('/')} />}
      </main>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 1: Balances
// -------------------------------------------------------------
function BalancesTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const dataQuery = useQuery({
    queryKey: ['entry-mode-balances'],
    queryFn: () =>
      api<{ balances: EntryModeBalancesDraft; egpLots: EntryModeEgpLotDraft[] }>(
        '/entry-mode/balances',
      ),
  });

  const [form, setForm] = useState<Partial<EntryModeBalancesDraft>>({});
  const [lotAmount, setLotAmount] = useState('');
  const [lotRate, setLotRate] = useState('');
  const [lotNote, setLotNote] = useState('');

  const balances = { ...dataQuery.data?.balances, ...form };
  const egpLots = dataQuery.data?.egpLots ?? [];

  const saveBalancesMutation = useMutation({
    mutationFn: (body: Partial<EntryModeBalancesDraft>) =>
      api('/entry-mode/balances', { method: 'PUT', body }),
    onSuccess: () => {
      setForm({});
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-balances'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const addLotMutation = useMutation({
    mutationFn: (lot: EntryModeEgpLotDraft) =>
      api('/entry-mode/egp-lots', { method: 'POST', body: lot }),
    onSuccess: () => {
      setLotAmount('');
      setLotRate('');
      setLotNote('');
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-balances'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const deleteLotMutation = useMutation({
    mutationFn: (id: string) => api(`/entry-mode/egp-lots/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-balances'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-base font-semibold text-white mb-4">{t('entryMode.balances.title')}</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.usdCash')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={balances.usdCash ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, usdCash: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.huaweiPoints')}
            </label>
            <input
              type="text"
              placeholder="0"
              value={balances.huaweiUnits ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, huaweiUnits: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.huaweiCost')}
            </label>
            <input
              type="text"
              placeholder="0.0000"
              value={balances.huaweiUsdPerUnit ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, huaweiUsdPerUnit: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.cnyUnits')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={balances.cnyUnits ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, cnyUnits: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.cnyCost')}
            </label>
            <input
              type="text"
              placeholder="0.0000"
              value={balances.cnyUsdPerUnit ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, cnyUsdPerUnit: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.balances.egpRate')}
            </label>
            <input
              type="text"
              placeholder="50.0000"
              value={balances.egpPerUsd ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, egpPerUsd: e.target.value }))}
              className={`w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm placeholder:text-slate-500 focus:outline-none focus:border-purple-500 ${
                balances.egpPerUsd ? 'text-white' : 'text-slate-500'
              }`}
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              saveBalancesMutation.mutate({
                usdCash: balances.usdCash ?? null,
                huaweiUnits: balances.huaweiUnits ?? null,
                huaweiUsdPerUnit: balances.huaweiUsdPerUnit ?? null,
                cnyUnits: balances.cnyUnits ?? null,
                cnyUsdPerUnit: balances.cnyUsdPerUnit ?? null,
                egpPerUsd: balances.egpPerUsd ?? null,
              })
            }
            disabled={saveBalancesMutation.isPending}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>

      {/* EGP Lots */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4">
          {t('entryMode.balances.egpLotsTitle')}
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
          <div>
            <input
              type="text"
              placeholder={t('entryMode.balances.egpLotAmount')}
              value={lotAmount}
              onChange={(e) => setLotAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>
          <div>
            <input
              type="text"
              placeholder={t('entryMode.balances.egpLotRate')}
              value={lotRate}
              onChange={(e) => setLotRate(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder={t('entryMode.balances.egpLotNote')}
              value={lotNote}
              onChange={(e) => setLotNote(e.target.value)}
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
            <Button
              variant="secondary"
              onClick={() =>
                addLotMutation.mutate({
                  amount: lotAmount,
                  rateSnapshot: lotRate || null,
                  incomeEligible: false,
                  note: lotNote || null,
                })
              }
              disabled={!lotAmount || addLotMutation.isPending}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {egpLots.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">{t('entryMode.balances.noEgpLots')}</p>
        ) : (
          <div className="divide-y divide-slate-800 border-t border-slate-800">
            {egpLots.map((lot) => (
              <div key={lot.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-white">{formatAmount(lot.amount)} EGP</span>
                  {lot.rateSnapshot && (
                    <span className="text-slate-400 ml-2">@ {lot.rateSnapshot} EGP/USD</span>
                  )}
                  {lot.note && <span className="text-slate-500 ml-2">({lot.note})</span>}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-rose-400 hover:text-rose-300"
                  onClick={() => lot.id && deleteLotMutation.mutate(lot.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.balances.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 2: Opening Stock
// -------------------------------------------------------------
function StockPackageRow({
  pkg,
  onSaveCost,
  isPending,
}: {
  pkg: EntryModeStockPackageDto;
  onSaveCost: (packageId: string, costUsd: string) => void;
  isPending: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [costInput, setCostInput] = useState(pkg.costUsdPerCard ?? '');
  const hasChanges = costInput !== (pkg.costUsdPerCard ?? '');
  const isAvailable = pkg.availableCount > 0;
  const totalVal =
    isAvailable && costInput && !isNaN(Number(costInput))
      ? new Decimal(costInput).times(pkg.availableCount).toFixed(4)
      : '0.0000';

  return (
    <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="font-bold text-white text-sm">{pkg.packageName}</span>
          <span className="text-[11px] bg-slate-800 text-slate-300 rounded-md px-2 py-0.5">
            {pkg.priceUsd} USD / {pkg.priceEgp} EGP
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`px-2 py-0.5 rounded-md font-semibold ${
              isAvailable
                ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/50'
                : 'bg-slate-800 text-slate-400'
            }`}
          >
            {pkg.availableCount}{' '}
            {t('entryMode.stock.availableCodes', { defaultValue: 'available codes' })}
          </span>
          {pkg.soldCount > 0 && (
            <span className="text-slate-500 text-[11px]">
              {pkg.soldCount} {t('entryMode.stock.sold', { defaultValue: 'sold' })} (
              {t('entryMode.stock.unknownCost', { defaultValue: 'تكلفة الشراء غير معروفة' })})
            </span>
          )}
          {pkg.removedCount > 0 && (
            <span className="text-slate-500 text-[11px]">
              {pkg.removedCount} {t('entryMode.stock.removed', { defaultValue: 'removed' })}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div className="w-36">
          <label className="text-[10px] text-slate-400 block mb-0.5 font-medium">
            {t('entryMode.stock.costPerCard', { defaultValue: 'Cost per card (USD)' })}
          </label>
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-bold">
              $
            </span>
            <input
              type="text"
              placeholder="0.00"
              value={costInput}
              disabled={!isAvailable || isPending}
              onChange={(e) => setCostInput(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700/80 rounded-lg pl-6 pr-3 py-1.5 text-xs text-white font-mono focus:outline-none focus:border-purple-500 disabled:opacity-50"
            />
          </div>
        </div>

        <div className="w-28 text-right">
          <label className="text-[10px] text-slate-400 block mb-0.5 font-medium">
            {t('entryMode.stock.packageTotal', { defaultValue: 'Total Value' })}
          </label>
          <p className="text-xs font-bold text-emerald-400 font-mono py-1.5 tabular-nums">
            ${formatAmount(totalVal, i18n.language)}
          </p>
        </div>

        <Button
          variant={hasChanges ? 'primary' : 'secondary'}
          className="mt-3.5 h-8 px-3 text-xs"
          disabled={!isAvailable || !costInput || isPending || !hasChanges}
          onClick={() => onSaveCost(pkg.packageId, costInput)}
        >
          {t('common.save', { defaultValue: 'Save' })}
        </Button>
      </div>
    </div>
  );
}

function StockTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const packagesQuery = useQuery({
    queryKey: ['entry-mode-stock-packages'],
    queryFn: () => api<EntryModeStockPackageDto[]>('/entry-mode/stock/packages'),
  });

  const stockQuery = useQuery({
    queryKey: ['entry-mode-stock'],
    queryFn: () => api<{ items: EntryModeStockItemView[] }>('/entry-mode/stock'),
  });

  const updateCostMutation = useMutation({
    mutationFn: ({ packageId, costUsd }: { packageId: string; costUsd: string }) =>
      api(`/entry-mode/stock/packages/${packageId}/cost`, {
        method: 'PUT',
        body: { costUsd },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-stock-packages'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const deleteStockMutation = useMutation({
    mutationFn: (id: string) => api(`/entry-mode/stock/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-stock'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const packages = packagesQuery.data ?? [];
  const items = stockQuery.data?.items ?? [];

  const totalAvailableCodes = packages.reduce((acc, p) => acc + p.availableCount, 0);
  const totalStockValUsd = packages.reduce(
    (acc, p) => acc.plus(p.totalValueUsd || '0'),
    new Decimal(0),
  );

  const hasUnpricedAvailable = packages.some(
    (p) => p.availableCount > 0 && (!p.costUsdPerCard || Number(p.costUsdPerCard) <= 0),
  );

  return (
    <div className="space-y-6">
      {/* Bot Packages Section */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-white mb-1">
              {t('entryMode.stock.packagesTitle', {
                defaultValue: 'رصيد باقات أكواد البوت (GearUp Packages)',
              })}
            </h2>
            <p className="text-xs text-slate-400">
              {t('entryMode.stock.packagesHint', {
                defaultValue:
                  'تم استيراد الباقات تلقائياً من قاعدة بيانات البوت. حدد تكلفة الشراء للكود المتاح لكل باقة. الأكواد المباعة أو المحذوفة تظل بتكلفة غير معروفة دون تغيير.',
              })}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-right">
              <span className="text-[10px] text-slate-500 block">
                {t('entryMode.stock.totalAvailable', { defaultValue: 'إجمالي الأكواد المتاحة' })}
              </span>
              <span className="text-sm font-bold text-white tabular-nums">
                {totalAvailableCodes} {t('stock.codes', { defaultValue: 'Codes' })}
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-right">
              <span className="text-[10px] text-slate-500 block">
                {t('entryMode.stock.totalStockValue', { defaultValue: 'إجمالي قيمة المخزون' })}
              </span>
              <span className="text-sm font-bold text-emerald-400 tabular-nums">
                ${formatAmount(totalStockValUsd.toFixed(4), i18n.language)}
              </span>
            </div>
          </div>
        </div>

        {hasUnpricedAvailable && (
          <div className="mb-4 bg-amber-950/40 border border-amber-800/60 rounded-xl p-3 text-xs text-amber-300 flex items-center gap-2">
            <span>⚠️</span>
            <span>
              {t('entryMode.stock.unpricedWarning', {
                defaultValue:
                  'توجد باقات تحتوي على أكواد متاحة بدون تحديد تكلفة الشراء. يجب تحديد تكلفة الشراء لجميع الباقات المتاحة لتتمكن من إطلاق النظام.',
              })}
            </span>
          </div>
        )}

        {packagesQuery.isLoading ? (
          <p className="text-xs text-slate-500 py-6 text-center">{t('common.loading')}</p>
        ) : packages.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">
            {t('entryMode.stock.noPackages', {
              defaultValue: 'لا توجد باقات مفعلة في قاعدة بيانات البوت.',
            })}
          </p>
        ) : (
          <div className="space-y-3">
            {packages.map((pkg) => (
              <StockPackageRow
                key={pkg.packageId}
                pkg={pkg}
                isPending={updateCostMutation.isPending}
                onSaveCost={(packageId, costUsd) =>
                  updateCostMutation.mutate({ packageId, costUsd })
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Legacy draft items if any exist */}
      {items.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
          <h3 className="text-sm font-semibold text-white mb-4">
            {t('entryMode.stock.currentItems')} ({items.length})
          </h3>
          <div className="divide-y divide-slate-800 max-h-60 overflow-y-auto">
            {items.map((item) => (
              <div key={item.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-mono text-purple-300 font-semibold">{item.maskedCode}</span>
                  <span className="text-slate-400 ml-3">
                    Cost: ${formatAmount(item.costPrice, i18n.language)}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-rose-400 hover:text-rose-300"
                  onClick={() => deleteStockMutation.mutate(item.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.stock.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 3: Existing Debts
// -------------------------------------------------------------
function DebtsTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [direction, setDirection] = useState<'Lent' | 'Borrowed'>('Lent');
  const [personName, setPersonName] = useState('');
  const [principal, setPrincipal] = useState('');
  const [paidAmount, setPaidAmount] = useState('0.0000');
  const [currency, setCurrency] = useState<'USD' | 'EGP' | 'CNY'>('USD');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');

  const debtsQuery = useQuery({
    queryKey: ['entry-mode-debts'],
    queryFn: () => api<{ debts: EntryModeDebtDraft[] }>('/entry-mode/debts'),
  });

  const addDebtMutation = useMutation({
    mutationFn: (debt: EntryModeDebtDraft) =>
      api('/entry-mode/debts', { method: 'POST', body: debt }),
    onSuccess: () => {
      setPersonName('');
      setPrincipal('');
      setPaidAmount('0.0000');
      setDueDate('');
      setNotes('');
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-debts'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const deleteDebtMutation = useMutation({
    mutationFn: (id: string) => api(`/entry-mode/debts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-debts'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const debts = debtsQuery.data?.debts ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-base font-semibold text-white mb-4">{t('entryMode.debts.title')}</h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.direction')}
            </label>
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as 'Lent' | 'Borrowed')}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            >
              <option value="Lent">{t('entryMode.debts.lent')}</option>
              <option value="Borrowed">{t('entryMode.debts.borrowed')}</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.person')}
            </label>
            <input
              type="text"
              placeholder="Name"
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.currency')}
            </label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP' | 'CNY')}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            >
              <option value="USD">USD</option>
              <option value="EGP">EGP</option>
              <option value="CNY">CNY</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.principal')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={principal}
              onChange={(e) => setPrincipal(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.paidAmount')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={paidAmount}
              onChange={(e) => setPaidAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.debts.dueDate')}
            </label>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>
        </div>

        <div className="mb-4">
          <label className="text-xs font-medium text-slate-400 block mb-1">
            {t('entryMode.debts.notes')}
          </label>
          <input
            type="text"
            placeholder="Optional notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
          />
        </div>

        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              addDebtMutation.mutate({
                direction,
                personName,
                principal,
                paidAmount: paidAmount || '0.0000',
                currency,
                dueDate: dueDate || null,
                notes: notes || null,
              })
            }
            disabled={!personName || !principal || addDebtMutation.isPending}
          >
            {t('entryMode.debts.addDebt')}
          </Button>
        </div>
      </div>

      {/* Debts list */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4">
          {t('entryMode.debts.currentDebts')} ({debts.length})
        </h3>
        {debts.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">{t('entryMode.debts.noDebts')}</p>
        ) : (
          <div className="divide-y divide-slate-800">
            {debts.map((d) => (
              <div key={d.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span
                    className={`font-semibold px-2 py-0.5 rounded-full mr-2 ${
                      d.direction === 'Lent'
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    }`}
                  >
                    {d.direction}
                  </span>
                  <span className="font-semibold text-white">{d.personName}</span>
                  <span className="text-slate-300 ml-2">
                    {formatAmount(d.principal)} {d.currency}
                  </span>
                  {Number(d.paidAmount) > 0 && (
                    <span className="text-slate-400 ml-2">
                      (Paid: {formatAmount(d.paidAmount)})
                    </span>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-rose-400 hover:text-rose-300"
                  onClick={() => d.id && deleteDebtMutation.mutate(d.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.debts.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 4: Existing Bills
// -------------------------------------------------------------
function BillsTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<'monthly' | 'yearly' | 'weekly' | 'daily'>('monthly');
  const [interval, setIntervalVal] = useState('1');
  const [anchorDate, setAnchorDate] = useState('2026-01-01');
  const [nextDueDate, setNextDueDate] = useState('2026-12-01');

  const billsQuery = useQuery({
    queryKey: ['entry-mode-bills'],
    queryFn: () => api<{ bills: EntryModeBillDraft[] }>('/entry-mode/bills'),
  });

  const addBillMutation = useMutation({
    mutationFn: (bill: EntryModeBillDraft) =>
      api('/entry-mode/bills', { method: 'POST', body: bill }),
    onSuccess: () => {
      setName('');
      setAmount('');
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-bills'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const deleteBillMutation = useMutation({
    mutationFn: (id: string) => api(`/entry-mode/bills/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-bills'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const bills = billsQuery.data?.bills ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-base font-semibold text-white mb-4">{t('entryMode.bills.title')}</h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.name')}
            </label>
            <input
              type="text"
              placeholder="Office Rent / Internet"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.amount')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.frequency')}
            </label>
            <select
              value={frequency}
              onChange={(e) =>
                setFrequency(e.target.value as 'monthly' | 'yearly' | 'weekly' | 'daily')
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            >
              <option value="monthly">{t('entryMode.bills.monthly')}</option>
              <option value="yearly">{t('entryMode.bills.yearly')}</option>
              <option value="weekly">{t('entryMode.bills.weekly')}</option>
              <option value="daily">{t('entryMode.bills.daily')}</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.interval')}
            </label>
            <input
              type="number"
              min="1"
              value={interval}
              onChange={(e) => setIntervalVal(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.anchorDate')}
            </label>
            <input
              type="date"
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.bills.nextDueDate')}
            </label>
            <input
              type="date"
              value={nextDueDate}
              onChange={(e) => setNextDueDate(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              addBillMutation.mutate({
                name,
                amount,
                frequency,
                interval: parseInt(interval, 10) || 1,
                anchorDate,
                nextDueDate,
                categoryId: null,
              })
            }
            disabled={!name || !amount || addBillMutation.isPending}
          >
            {t('entryMode.bills.addBill')}
          </Button>
        </div>
      </div>

      {/* Bills list */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4">
          {t('entryMode.bills.currentBills')} ({bills.length})
        </h3>
        {bills.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">{t('entryMode.bills.noBills')}</p>
        ) : (
          <div className="divide-y divide-slate-800">
            {bills.map((b) => (
              <div key={b.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-white">{b.name}</span>
                  <span className="text-slate-300 ml-2">${formatAmount(b.amount)}</span>
                  <span className="text-slate-400 ml-2">({b.frequency})</span>
                  <span className="text-slate-500 ml-2">Next due: {b.nextDueDate}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-rose-400 hover:text-rose-300"
                  onClick={() => b.id && deleteBillMutation.mutate(b.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.bills.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 5: Existing Investments
// -------------------------------------------------------------
function InvestmentsTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [kind, setKind] = useState<'direct_stocks' | 'clouds' | 'gold_funds' | 'equity_funds'>(
    'direct_stocks',
  );
  const [amountEgp, setAmountEgp] = useState('');
  const [startDate, setStartDate] = useState('2026-01-01');

  const invQuery = useQuery({
    queryKey: ['entry-mode-investments'],
    queryFn: () => api<{ investments: EntryModeInvestmentDraft[] }>('/entry-mode/investments'),
  });

  const addInvMutation = useMutation({
    mutationFn: (inv: EntryModeInvestmentDraft) =>
      api('/entry-mode/investments', { method: 'POST', body: inv }),
    onSuccess: () => {
      setName('');
      setAmountEgp('');
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-investments'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const deleteInvMutation = useMutation({
    mutationFn: (id: string) => api(`/entry-mode/investments/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-investments'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const investments = invQuery.data?.investments ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-base font-semibold text-white mb-4">
          {t('entryMode.investments.title')}
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-4">
          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.investments.name')}
            </label>
            <input
              type="text"
              placeholder="Investment name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.investments.kind')}
            </label>
            <select
              value={kind}
              onChange={(e) =>
                setKind(
                  e.target.value as 'direct_stocks' | 'clouds' | 'gold_funds' | 'equity_funds',
                )
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            >
              <option value="direct_stocks">{t('entryMode.investments.directStocks')}</option>
              <option value="clouds">{t('entryMode.investments.clouds')}</option>
              <option value="gold_funds">{t('entryMode.investments.goldFunds')}</option>
              <option value="equity_funds">{t('entryMode.investments.equityFunds')}</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.investments.amountEgp')}
            </label>
            <input
              type="text"
              placeholder="0.00"
              value={amountEgp}
              onChange={(e) => setAmountEgp(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400 block mb-1">
              {t('entryMode.investments.startDate')}
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              addInvMutation.mutate({
                name,
                kind,
                amountEgp,
                startDate,
                detailsJson: null,
              })
            }
            disabled={!name || !amountEgp || addInvMutation.isPending}
          >
            {t('entryMode.investments.addInvestment')}
          </Button>
        </div>
      </div>

      {/* Investments list */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4">
          {t('entryMode.investments.currentInvestments')} ({investments.length})
        </h3>
        {investments.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">{t('entryMode.investments.noInvestments')}</p>
        ) : (
          <div className="divide-y divide-slate-800">
            {investments.map((inv) => (
              <div key={inv.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-white">{inv.name}</span>
                  <span className="text-slate-400 ml-2">({inv.kind})</span>
                  <span className="text-emerald-400 font-semibold ml-2">
                    {formatAmount(inv.amountEgp)} EGP
                  </span>
                  <span className="text-slate-500 ml-2">Started: {inv.startDate}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-rose-400 hover:text-rose-300"
                  onClick={() => inv.id && deleteInvMutation.mutate(inv.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.investments.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 6: Bot Opening
// -------------------------------------------------------------
function BotTab({
  confirmed,
  onToggleConfirm,
}: {
  confirmed: boolean;
  onToggleConfirm: (val: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const dataQuery = useQuery({
    queryKey: ['entry-mode-balances'],
    queryFn: () =>
      api<{ balances: EntryModeBalancesDraft; egpLots: EntryModeEgpLotDraft[] }>(
        '/entry-mode/balances',
      ),
  });

  const [startWithoutBot, setStartWithoutBot] = useState<boolean | null>(null);
  const [botUsd, setBotUsd] = useState<string | null>(null);
  const [botEgp, setBotEgp] = useState<string | null>(null);

  const balances = dataQuery.data?.balances;
  const effectiveStartWithoutBot = startWithoutBot ?? balances?.startWithoutBot ?? false;
  const effectiveBotUsd = botUsd ?? balances?.botUnspentUsd ?? '';
  const effectiveBotEgp = botEgp ?? balances?.botUnspentEgp ?? '';

  const saveBotMutation = useMutation({
    mutationFn: (body: Partial<EntryModeBalancesDraft>) =>
      api('/entry-mode/balances', { method: 'PUT', body }),
    onSuccess: () => {
      setStartWithoutBot(null);
      setBotUsd(null);
      setBotEgp(null);
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-balances'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-status'] });
      void queryClient.invalidateQueries({ queryKey: ['entry-mode-preview'] });
      notifySuccess(t('common.save'));
    },
    onError: (err: Error) => notifyError(err?.message ?? t('errors.generic')),
  });

  const handleSave = () => {
    saveBotMutation.mutate({
      startWithoutBot: effectiveStartWithoutBot,
      botUnspentUsd: effectiveStartWithoutBot ? '0.0000' : effectiveBotUsd || '0.0000',
      botUnspentEgp: effectiveStartWithoutBot ? '0.0000' : effectiveBotEgp || '0.0000',
    });
  };

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-base font-semibold text-white mb-2">{t('entryMode.bot.title')}</h2>
        <p className="text-xs text-slate-400 mb-6">{t('entryMode.bot.verifyNotice')}</p>

        <div className="mb-6 p-4 rounded-xl bg-slate-950 border border-slate-800">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={effectiveStartWithoutBot}
              onChange={(e) => setStartWithoutBot(e.target.checked)}
              className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-purple-600 focus:ring-purple-500"
            />
            <div>
              <span className="text-sm font-semibold text-white block">
                {t('entryMode.bot.startWithoutBot')}
              </span>
              <span className="text-xs text-slate-400 block">
                {t('entryMode.bot.startWithoutBotHint')}
              </span>
            </div>
          </label>
        </div>

        {!effectiveStartWithoutBot && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
            <div>
              <label className="text-xs font-medium text-slate-400 block mb-1">
                {t('entryMode.bot.unspentUsd')}
              </label>
              <input
                type="text"
                placeholder="0.00"
                value={effectiveBotUsd}
                onChange={(e) => setBotUsd(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-400 block mb-1">
                {t('entryMode.bot.unspentEgp')}
              </label>
              <input
                type="text"
                placeholder="0.00"
                value={effectiveBotEgp}
                onChange={(e) => setBotEgp(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500"
              />
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <Button variant="primary" onClick={handleSave} disabled={saveBotMutation.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </div>

      {/* Confirmation toggle */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
          />
          <span className="text-xs sm:text-sm text-slate-300 font-medium">
            {t('entryMode.bot.confirmSection')}
          </span>
        </label>
        {confirmed && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// TAB 7: Preview & Go Live
// -------------------------------------------------------------
function PreviewAndGoLiveTab({ onGoLiveSuccess }: { onGoLiveSuccess: () => void }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const [confirmationText, setConfirmationText] = useState('');
  const [botMismatchDetails, setBotMismatchDetails] = useState<{
    enteredUsd?: string;
    botUsd?: string;
    enteredEgp?: string;
    botEgp?: string;
  } | null>(null);

  const previewQuery = useQuery({
    queryKey: ['entry-mode-preview'],
    queryFn: () => api<EntryModePreviewDto>('/entry-mode/preview'),
    refetchInterval: 5_000,
  });

  const goLiveMutation = useMutation({
    mutationFn: (body: GoLiveInput) =>
      api<{ success: boolean; liveAt: string; operationId: string }>('/entry-mode/go-live', {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      notifySuccess(t('entryMode.preview.successTitle'));
      void queryClient.invalidateQueries();
      setTimeout(onGoLiveSuccess, 1500);
    },
    onError: (err: Error) => {
      if (
        err instanceof ApiClientError &&
        (err.code === 'BOT_BALANCE_MISMATCH' || err.status === 409)
      ) {
        setBotMismatchDetails((err.details as Record<string, string>) ?? {});
      }
      notifyError(err.message || t('errors.generic'));
    },
  });

  const preview = previewQuery.data;
  if (!preview) return null;

  const isAr = i18n.language.startsWith('ar');
  const canSubmit =
    preview.canGoLive && confirmationText === 'GO LIVE' && !goLiveMutation.isPending;

  const handleGoLive = () => {
    if (!canSubmit) return;
    goLiveMutation.mutate({
      operationId: `golive-${Date.now()}`,
      previewToken: preview.previewToken,
      confirmation: 'GO LIVE',
      backupAcknowledged: true,
    });
  };

  return (
    <div className="space-y-6">
      {/* Metrics Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <span className="text-xs text-slate-400 block mb-1">{t('entryMode.totalCapital')}</span>
          <span className="text-2xl font-bold text-emerald-400">
            ${formatAmount(preview.totalCapitalUsd)}
          </span>
          <span className="text-xs text-slate-500 block mt-1">
            Cash, native wallets, stock, debts, investments
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <span className="text-xs text-slate-400 block mb-1">{t('entryMode.openingProfit')}</span>
          <span className="text-2xl font-bold text-slate-200">
            ${formatAmount(preview.openingProfitUsd)}
          </span>
          <span className="text-xs text-emerald-400 block mt-1">✓ {t('entryMode.mustBeZero')}</span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <span className="text-xs text-slate-400 block mb-1">Opening Stock</span>
          <span className="text-2xl font-bold text-purple-400">
            {preview.breakdown.stockCount} items
          </span>
          <span className="text-xs text-slate-400 block mt-1">
            Value: ${formatAmount(preview.breakdown.stockValueUsd)}
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <span className="text-xs text-slate-400 block mb-1">Net Debts</span>
          <span className="text-2xl font-bold text-slate-200">
            ${formatAmount(preview.breakdown.debtsNetUsd)}
          </span>
          <span className="text-xs text-slate-400 block mt-1">
            Lent: ${formatAmount(preview.breakdown.debtsLentUsd)} / Borrowed: $
            {formatAmount(preview.breakdown.debtsBorrowedUsd)}
          </span>
        </div>
      </div>

      {/* Breakdown Details */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4">Capital Components Breakdown</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">USD Cash</span>
            <span className="font-semibold text-white">
              ${formatAmount(preview.breakdown.usdCashBalance)}
            </span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">EGP Cash</span>
            <span className="font-semibold text-white">
              {formatAmount(preview.breakdown.egpBalance)} EGP ($
              {formatAmount(preview.breakdown.egpValueUsd)})
            </span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">Huawei Points</span>
            <span className="font-semibold text-white">
              {formatAmount(preview.breakdown.huaweiUnits)} pts ($
              {formatAmount(preview.breakdown.huaweiValueUsd)})
            </span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">CNY Units</span>
            <span className="font-semibold text-white">
              {formatAmount(preview.breakdown.cnyUnits)} ¥ ($
              {formatAmount(preview.breakdown.cnyValueUsd)})
            </span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">Investments</span>
            <span className="font-semibold text-white">
              {formatAmount(preview.breakdown.investmentsPrincipalEgp)} EGP ($
              {formatAmount(preview.breakdown.investmentsValueUsd)})
            </span>
          </div>
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-850">
            <span className="text-slate-400 block">Bot Unspent Deposits</span>
            <span className="font-semibold text-white">
              ${formatAmount(preview.breakdown.botUnspentTotalUsd)}
            </span>
          </div>
        </div>
      </div>

      {/* Bot Mismatch Warning */}
      {botMismatchDetails && (
        <div className="bg-rose-950/40 border border-rose-800 rounded-2xl p-4 text-xs text-rose-300">
          <div className="flex items-center gap-2 font-semibold text-rose-200 mb-2">
            <AlertCircle className="h-4 w-4 text-rose-400" />
            <span>{t('entryMode.preview.botMismatch')}</span>
          </div>
          <p className="mb-2">{t('entryMode.preview.botMismatchHint')}</p>
          {botMismatchDetails.enteredUsd && (
            <div className="font-mono bg-slate-950 p-2 rounded-lg border border-rose-900/50">
              Entered USD: {botMismatchDetails.enteredUsd} | Bot live USD:{' '}
              {botMismatchDetails.botUsd}
              <br />
              Entered EGP: {botMismatchDetails.enteredEgp} | Bot live EGP:{' '}
              {botMismatchDetails.botEgp}
            </div>
          )}
        </div>
      )}

      {/* Validation Errors & Warnings */}
      {preview.errors.length > 0 && (
        <div className="bg-rose-950/30 border border-rose-800/80 rounded-2xl p-4">
          <div className="flex items-center gap-2 text-rose-300 font-semibold text-sm mb-2">
            <AlertCircle className="h-4 w-4" />
            <span>
              {t('entryMode.preview.errorsTitle')} ({preview.errors.length})
            </span>
          </div>
          <ul className="space-y-1 text-xs text-rose-200 list-disc list-inside">
            {preview.errors.map((err, idx) => (
              <li key={idx}>{isAr ? err.messageAr : err.messageEn}</li>
            ))}
          </ul>
        </div>
      )}

      {preview.warnings.length > 0 && (
        <div className="bg-amber-950/30 border border-amber-800/80 rounded-2xl p-4">
          <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm mb-2">
            <AlertTriangle className="h-4 w-4" />
            <span>
              {t('entryMode.preview.warningsTitle')} ({preview.warnings.length})
            </span>
          </div>
          <ul className="space-y-1 text-xs text-amber-200 list-disc list-inside">
            {preview.warnings.map((warn, idx) => (
              <li key={idx}>{isAr ? warn.messageAr : warn.messageEn}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Go Live Action Card */}
      <div className="bg-slate-900 border border-purple-900/40 rounded-2xl p-6 space-y-6">
        <div>
          <h3 className="text-base font-semibold text-white mb-1">
            {preview.canGoLive
              ? t('entryMode.preview.canGoLive')
              : t('entryMode.preview.cannotGoLive')}
          </h3>
          <p className="text-xs text-slate-400">{t('entryMode.preview.typePrompt')}</p>
        </div>

        {/* Warning Banner regarding external database backup */}
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
          {isAr
            ? 'هذا التطبيق لا يقوم بإنشاء نسخة احتياطية. بعد الإطلاق الحي، الاسترجاع الوحيد هو نسخة احتياطية لقاعدة البيانات أخذتها بنفسك.'
            : 'This app does not take a backup. After Go Live the only rollback is a database backup you took yourself.'}
        </div>

        {/* Confirmation */}
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
          <label className="text-xs font-semibold text-white block">
            {t('entryMode.preview.step2')}
          </label>
          <p className="text-xs text-slate-400">{t('entryMode.preview.typePrompt')}</p>
          <input
            type="text"
            placeholder="GO LIVE"
            value={confirmationText}
            onChange={(e) => setConfirmationText(e.target.value)}
            className="w-full max-w-xs bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono font-bold text-purple-300 focus:outline-none focus:border-purple-500"
          />
        </div>

        {/* Final Button */}
        <div className="flex items-center justify-between pt-2">
          <div className="text-xs text-slate-400">
            {!preview.canGoLive && (
              <span className="text-rose-400 font-medium">Resolve errors first</span>
            )}
            {preview.canGoLive && confirmationText !== 'GO LIVE' && (
              <span className="text-purple-300 font-medium">Type 'GO LIVE' to proceed</span>
            )}
          </div>

          <Button
            variant="success"
            size="lg"
            onClick={handleGoLive}
            disabled={!canSubmit}
            className="px-6"
          >
            <Rocket className="h-5 w-5" />
            <span>
              {goLiveMutation.isPending
                ? t('entryMode.preview.inProgress')
                : t('entryMode.preview.goLiveButton')}
            </span>
          </Button>
        </div>
      </div>
    </div>
  );
}
