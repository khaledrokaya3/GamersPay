import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ShieldCheck,
  Plus,
  Search,
  Copy,
  Check,
  Eye,
  EyeOff,
  Pencil,
  Coins,
  FileText,
  LayoutGrid,
  List,
  ChevronDown,
} from 'lucide-react';
import { api } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { EmptyState, ListSkeleton } from '../../shared/ui/states';
import { notifySuccess, notifyError } from '../../shared/ui/notify';
import type { ManagedAccountDto } from '../../contract/managed-accounts';
import { ManagedAccountModal } from './ManagedAccountModal';

const PLATFORM_FILTERS = [
  'all',
  'Bybit',
  'Razer',
  'Huawei',
  'Google',
  'Steam',
  'Binance',
  'Other',
] as const;

type SortOption = 'recent' | 'platform' | 'email';
type ViewMode = 'grid' | 'list';

function getPlatformBadgeStyle(type: string): { bg: string; border: string; text: string } {
  switch (type.toLowerCase()) {
    case 'razer':
      return {
        bg: 'bg-[#05281E]',
        border: 'border-[#10B981]/40',
        text: 'text-[#10B981]',
      };
    case 'bybit':
      return {
        bg: 'bg-[#2D1605]',
        border: 'border-[#F97316]/40',
        text: 'text-[#FB923C]',
      };
    case 'huawei':
      return {
        bg: 'bg-[#2C0A10]',
        border: 'border-[#F43F5E]/40',
        text: 'text-[#FB7185]',
      };
    case 'google':
      return {
        bg: 'bg-[#0A1633]',
        border: 'border-[#3B82F6]/40',
        text: 'text-[#60A5FA]',
      };
    case 'steam':
      return {
        bg: 'bg-[#06202B]',
        border: 'border-[#06B6D4]/40',
        text: 'text-[#22D3EE]',
      };
    case 'binance':
      return {
        bg: 'bg-[#2C2005]',
        border: 'border-[#F59E0B]/40',
        text: 'text-[#FBBF24]',
      };
    default:
      return {
        bg: 'bg-[#1F1035]',
        border: 'border-[#A855F7]/40',
        text: 'text-[#C084FC]',
      };
  }
}

export function ManagedAccountsPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const [selectedPlatform, setSelectedPlatform] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('recent');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ManagedAccountDto | null>(null);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const { data: accounts, isLoading } = useQuery<ManagedAccountDto[]>({
    queryKey: ['managed-accounts'],
    queryFn: () => api<ManagedAccountDto[]>('/managed-accounts'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      return api(`/managed-accounts/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      notifySuccess(t('toast.deleted'));
      void queryClient.invalidateQueries({ queryKey: ['managed-accounts'] });
    },
    onError: (err) => {
      notifyError(err);
    },
  });

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const copyToClipboard = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      notifySuccess(t('managedAccounts.copied'));
      setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      // Fallback
    }
  };

  const platformCounts = useMemo(() => {
    const counts: Record<string, number> = { all: accounts?.length ?? 0 };
    const known = ['bybit', 'razer', 'huawei', 'google', 'steam', 'binance'];

    PLATFORM_FILTERS.forEach((p) => {
      if (p === 'all') return;
      if (p === 'Other') {
        counts[p] = (accounts ?? []).filter(
          (acc) => !known.includes(acc.platformType.toLowerCase()),
        ).length;
      } else {
        counts[p] = (accounts ?? []).filter(
          (acc) => acc.platformType.toLowerCase() === p.toLowerCase(),
        ).length;
      }
    });

    return counts;
  }, [accounts]);

  const filteredAndSortedAccounts = useMemo(() => {
    if (!accounts) return [];
    const list = accounts.filter((acc) => {
      if (selectedPlatform !== 'all') {
        if (selectedPlatform === 'Other') {
          const known = ['bybit', 'razer', 'huawei', 'google', 'steam', 'binance'];
          if (known.includes(acc.platformType.toLowerCase())) return false;
        } else if (acc.platformType.toLowerCase() !== selectedPlatform.toLowerCase()) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const inEmail = acc.email.toLowerCase().includes(q);
        const inPlatform = acc.platformType.toLowerCase().includes(q);
        const inNotes = acc.notes ? acc.notes.toLowerCase().includes(q) : false;
        const inBalance = acc.balance ? acc.balance.toLowerCase().includes(q) : false;
        if (!inEmail && !inPlatform && !inNotes && !inBalance) return false;
      }

      return true;
    });

    if (sortBy === 'platform') {
      return [...list].sort((a, b) => a.platformType.localeCompare(b.platformType));
    }
    if (sortBy === 'email') {
      return [...list].sort((a, b) => a.email.localeCompare(b.email));
    }
    return [...list].sort((a, b) => {
      if (a.createdAt && b.createdAt) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return 0;
    });
  }, [accounts, selectedPlatform, searchQuery, sortBy]);

  return (
    <div dir={i18n.dir()} className="w-full">
      <div className="rounded-3xl border border-[#1A1D2E] bg-[#0E0F1A] p-5 sm:p-7 shadow-2xl space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#13132B] border border-[#7C3AED]/40 shadow-[0_0_15px_rgba(124,58,237,0.3)] text-[#A855F7]">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                  {t('managedAccounts.title')}
                </h1>
                <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded-full text-xs font-black bg-[#241744] text-[#A855F7] border border-[#7C3AED]/40 shadow-sm">
                  {accounts?.length ?? 0}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5 font-medium">
                {t('managedAccounts.subtitle')}
              </p>
            </div>
          </div>
          <Button
            onClick={() => {
              setEditingAccount(null);
              setModalOpen(true);
            }}
            className="self-start sm:self-auto flex items-center gap-2 bg-gradient-to-r from-[#8B5CF6] via-[#7C3AED] to-[#6366F1] hover:brightness-110 text-white font-bold px-4 py-2.5 rounded-xl shadow-[0_0_20px_rgba(139,92,246,0.45)] transition-all"
          >
            <Plus className="h-4 w-4" />
            <span>{t('managedAccounts.addAccount')}</span>
          </Button>
        </div>

        {/* Divider */}
        <div className="border-b border-[#1A1D2E]/80" />

        {/* Search Bar */}
        <div className="relative">
          <Search className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('managedAccounts.searchPlaceholder')}
            className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] ps-10 pe-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors"
          />
        </div>

        {/* Controls Bar: Sort Dropdown + View Toggle */}
        <div className="flex items-center justify-between gap-3">
          <div className="relative">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="appearance-none bg-[#0B0C16] border border-[#1A1D2E] text-slate-300 text-xs font-semibold ps-3.5 pe-8 py-2 rounded-xl focus:border-[#8B5CF6] focus:outline-none cursor-pointer"
            >
              <option value="recent">{t('managedAccounts.sortRecentlyAdded')}</option>
              <option value="platform">{t('managedAccounts.sortPlatform')}</option>
              <option value="email">{t('managedAccounts.sortEmail')}</option>
            </select>
            <ChevronDown className="absolute end-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
          </div>

          <div className="flex items-center gap-1 bg-[#0B0C16] p-1 rounded-xl border border-[#1A1D2E]">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={
                viewMode === 'grid'
                  ? 'bg-[#8B5CF6] text-white p-1.5 rounded-lg shadow-[0_0_10px_rgba(139,92,246,0.4)] transition-all'
                  : 'text-slate-400 hover:text-white p-1.5 rounded-lg transition-colors'
              }
              title={t('managedAccounts.gridView')}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={
                viewMode === 'list'
                  ? 'bg-[#8B5CF6] text-white p-1.5 rounded-lg shadow-[0_0_10px_rgba(139,92,246,0.4)] transition-all'
                  : 'text-slate-400 hover:text-white p-1.5 rounded-lg transition-colors'
              }
              title={t('managedAccounts.listView')}
            >
              <List className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter Chips with Nested Count Badges */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin">
          {PLATFORM_FILTERS.map((p) => {
            const isSelected = selectedPlatform === p;
            const count = platformCounts[p] ?? 0;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setSelectedPlatform(p)}
                className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all border flex items-center gap-2 ${
                  isSelected
                    ? 'bg-[#241344] border-[#8B5CF6] text-white shadow-[0_0_12px_rgba(139,92,246,0.35)]'
                    : 'bg-[#0B0C16] border-[#1A1D2E] text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                <span>{p === 'all' ? t('managedAccounts.allPlatforms') : p}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] min-w-[18px] text-center font-bold ${
                    isSelected ? 'bg-[#7C3AED] text-white' : 'bg-[#141624] text-slate-500'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Main Content Area */}
        {isLoading ? (
          <ListSkeleton />
        ) : filteredAndSortedAccounts.length === 0 ? (
          <EmptyState
            title={t('managedAccounts.noAccounts')}
            body={t('managedAccounts.noAccountsSub')}
            icon={ShieldCheck}
          />
        ) : viewMode === 'list' ? (
          <div className="overflow-x-auto rounded-2xl border border-[#1A1D2E] bg-[#0B0C16]">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1A1D2E] bg-[#0E0F1A]/90 text-slate-400 uppercase tracking-wider font-semibold">
                  <th className="py-3 px-4 text-start">{t('managedAccounts.platform')}</th>
                  <th className="py-3 px-4 text-start">{t('managedAccounts.emailOrUser')}</th>
                  <th className="py-3 px-4 text-start">{t('managedAccounts.password')}</th>
                  <th className="py-3 px-4 text-start">{t('managedAccounts.balance')}</th>
                  <th className="py-3 px-4 text-start">{t('managedAccounts.notes')}</th>
                  <th className="py-3 px-4 text-end">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A1D2E]/60">
                {filteredAndSortedAccounts.map((account) => {
                  const badgeStyle = getPlatformBadgeStyle(account.platformType);
                  const isRevealed = revealedIds.has(account.id);
                  const isEmailCopied = copiedKey === `email-${account.id}`;
                  const isPassCopied = copiedKey === `pass-${account.id}`;

                  return (
                    <tr key={account.id} className="hover:bg-[#101222]/80 transition-colors">
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${badgeStyle.bg} ${badgeStyle.border} ${badgeStyle.text}`}
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-current" />
                          {account.platformType}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-200 select-all font-semibold">
                            {account.email}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(account.email, `email-${account.id}`)}
                            className="text-slate-400 hover:text-purple-300 transition-colors p-1"
                            title={t('managedAccounts.copyEmail')}
                          >
                            {isEmailCopied ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-300 select-all">
                            {isRevealed ? account.password : '••••••••••••'}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleReveal(account.id)}
                            className="text-slate-400 hover:text-purple-300 transition-colors p-1"
                            title={
                              isRevealed
                                ? t('managedAccounts.hidePassword')
                                : t('managedAccounts.showPassword')
                            }
                          >
                            {isRevealed ? (
                              <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(account.password, `pass-${account.id}`)}
                            className="text-slate-400 hover:text-purple-300 transition-colors p-1"
                            title={t('managedAccounts.copyPassword')}
                          >
                            {isPassCopied ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {account.balance ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#13122A] border border-[#8B5CF6]/30 text-[#C084FC] text-xs font-semibold">
                            <Coins className="h-3 w-3 shrink-0" />
                            {account.balance}
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        {account.notes ? (
                          <span className="text-slate-400 truncate block" title={account.notes}>
                            {account.notes}
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-end">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                              setEditingAccount(account);
                              setModalOpen(true);
                            }}
                            className="h-11 w-11 rounded-lg  text-slate-400 hover:text-blue-300 hover:bg-slate-800/60"
                            title={t('common.edit')}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <ConfirmButton
                            label={t('common.delete')}
                            title={t('common.delete')}
                            body={t('managedAccounts.deleteConfirm')}
                            iconOnly
                            onConfirm={() => deleteMutation.mutate(account.id)}
                            disabled={deleteMutation.isPending}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4.5">
            {filteredAndSortedAccounts.map((account) => {
              const badgeStyle = getPlatformBadgeStyle(account.platformType);
              const isRevealed = revealedIds.has(account.id);
              const isEmailCopied = copiedKey === `email-${account.id}`;
              const isPassCopied = copiedKey === `pass-${account.id}`;

              return (
                <article
                  key={account.id}
                  className="group relative rounded-2xl border border-[#1A1D2E] bg-gradient-to-b from-[#101222] to-[#0A0B14] p-4.5 shadow-xl hover:border-[#8B5CF6]/50 transition-all duration-200 flex flex-col justify-between space-y-3.5"
                >
                  {/* Header: Platform & Actions */}
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${badgeStyle.bg} ${badgeStyle.border} ${badgeStyle.text}`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                      {account.platformType}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          setEditingAccount(account);
                          setModalOpen(true);
                        }}
                        className="h-11 w-11 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors"
                        title={t('common.edit')}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <ConfirmButton
                        label={t('common.delete')}
                        title={t('common.delete')}
                        body={t('managedAccounts.deleteConfirm')}
                        iconOnly
                        onConfirm={() => deleteMutation.mutate(account.id)}
                        disabled={deleteMutation.isPending}
                      />
                    </div>
                  </div>

                  {/* Email Field */}
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                      {t('managedAccounts.emailOrUser')}
                    </label>
                    <div className="flex items-center justify-between gap-2 bg-[#0B0C16] border border-[#1A1D2E] rounded-xl px-3 py-2">
                      <span className="font-mono text-xs sm:text-sm font-semibold text-slate-200 truncate select-all">
                        {account.email}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(account.email, `email-${account.id}`)}
                        className="shrink-0 text-slate-400 hover:text-[#A855F7] transition-colors p-1"
                        title={t('managedAccounts.copyEmail')}
                      >
                        {isEmailCopied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Password Field */}
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                      {t('managedAccounts.password')}
                    </label>
                    <div className="flex items-center justify-between gap-2 bg-[#0B0C16] border border-[#1A1D2E] rounded-xl px-3 py-2">
                      <span className="font-mono text-xs sm:text-sm text-slate-300 truncate select-all">
                        {isRevealed ? account.password : '••••••••••••'}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleReveal(account.id)}
                          className="text-slate-400 hover:text-[#A855F7] transition-colors p-1"
                          title={
                            isRevealed
                              ? t('managedAccounts.hidePassword')
                              : t('managedAccounts.showPassword')
                          }
                        >
                          {isRevealed ? (
                            <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(account.password, `pass-${account.id}`)}
                          className="text-slate-400 hover:text-[#A855F7] transition-colors p-1"
                          title={t('managedAccounts.copyPassword')}
                        >
                          {isPassCopied ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Optional Balance */}
                  {account.balance ? (
                    <div className="flex items-center gap-2 bg-[#13122A] border border-[#8B5CF6]/20 rounded-xl px-3 py-1.5 text-[#C084FC]">
                      <Coins className="h-5.5 w-5.5 shrink-0" />
                      <span className="text-lg font-semibold truncate">{account.balance}</span>
                    </div>
                  ) : null}

                  {/* Optional Notes */}
                  {account.notes ? (
                    <div className="flex items-start gap-2 text-xs text-slate-400 bg-[#0B0C16]/70 rounded-xl p-2.5 border border-[#1A1D2E]">
                      <FileText className="h-3.5 w-3.5 mt-0.5 shrink-0 text-slate-500" />
                      <p className="line-clamp-2 break-words leading-relaxed">{account.notes}</p>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}

        {/* Add / Edit Modal */}
        <ManagedAccountModal
          isOpen={modalOpen}
          onClose={() => {
            setModalOpen(false);
            setEditingAccount(null);
          }}
          account={editingAccount}
        />
      </div>
    </div>
  );
}
