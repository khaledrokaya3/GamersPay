import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  RotateCcw,
  Search,
  Trash2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import { api } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { Modal } from '../../shared/ui/modal';
import { startToast } from '../../shared/ui/notify';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { InventoryCrate3D } from '../../shared/ui/illustrations';

export interface ImportPinItem {
  id?: string;
  line: number;
  code?: string;
  masked?: string;
  cost?: string;
}

export interface RejectedPinItem {
  line: number;
  code: string;
  masked: string;
  state: string;
  reason?: string;
  canRestore?: boolean;
}

export interface StockImportResultData {
  valid: number;
  duplicates: number;
  invalid: number;
  batchId?: string | null;
  productId: string;
  defaultCost?: string | null;
  imported?: ImportPinItem[];
  rejected?: RejectedPinItem[];
  removedDuplicatesCount?: number;
}

interface StockImportResultProps {
  data: StockImportResultData;
  productName?: string;
  onClose: () => void;
  onRefreshStock?: () => void;
}

export function StockImportResult({
  data,
  productName,
  onClose,
  onRefreshStock,
}: StockImportResultProps) {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === 'ar';
  const ArrowBack = isRtl ? ArrowRight : ArrowLeft;

  const [activeTab, setActiveTab] = useState<'all' | 'imported' | 'restorable' | 'rejected'>('all');
  const [search, setSearch] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Modals state
  const [revertModalOpen, setRevertModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [isReverting, setIsReverting] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isReverted, setIsReverted] = useState(false);
  const [isRestored, setIsRestored] = useState(false);

  const importedList = useMemo(() => data.imported ?? [], [data.imported]);
  const rejectedList = useMemo(() => data.rejected ?? [], [data.rejected]);
  const restorableList = useMemo(() => rejectedList.filter((r) => r.canRestore), [rejectedList]);
  const restorableCount = data.removedDuplicatesCount ?? restorableList.length;
  const totalCount = data.valid + data.duplicates + data.invalid;

  const copyToClipboard = (text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedCode(text);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  const handleRevertBatch = async () => {
    if (!data.batchId) return;
    setIsReverting(true);
    const toast = startToast(t('trade.removing', { defaultValue: 'جاري التراجع عن الاستيراد...' }));
    try {
      const res = await api<{ revertedCount: number }>('/inventory/revert-batch', {
        method: 'POST',
        body: { batchId: data.batchId, productId: data.productId },
      });
      toast.succeed(t('stock.revertSuccess', { count: res.revertedCount }));
      setIsReverted(true);
      setRevertModalOpen(false);
      void invalidateFinancialQueries();
      onRefreshStock?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('errors.generic');
      toast.fail(message);
    } finally {
      setIsReverting(false);
    }
  };

  const handleRestoreRemoved = async () => {
    if (restorableList.length === 0) return;
    setIsRestoring(true);
    const toast = startToast(t('trade.importing', { defaultValue: 'جاري استعادة الأكواد...' }));
    try {
      const codesToRestore = restorableList.map((r) => r.code);
      const res = await api<{ restoredCount: number }>('/inventory/restore-removed', {
        method: 'POST',
        body: {
          productId: data.productId,
          codes: codesToRestore,
          costPrice: data.defaultCost || null,
        },
      });
      toast.succeed(t('stock.restoreSuccess', { count: res.restoredCount }));
      setIsRestored(true);
      setRestoreModalOpen(false);
      void invalidateFinancialQueries();
      onRefreshStock?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('errors.generic');
      toast.fail(message);
    } finally {
      setIsRestoring(false);
    }
  };

  const getReasonBadge = (reason?: string, canRestore?: boolean) => {
    if (canRestore || reason === 'already_removed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-0.5 text-xs font-semibold text-cyan-300">
          <RotateCcw className="h-3 w-3" />
          {t('stock.reasonAlreadyRemoved', { defaultValue: 'كود مسحوب سابقاً (غير مباع)' })}
        </span>
      );
    }
    if (reason === 'already_sold') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/30 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
          <XCircle className="h-3 w-3" />
          {t('stock.reasonAlreadySold', { defaultValue: 'كود مباع سابقاً' })}
        </span>
      );
    }
    if (reason === 'duplicate_in_stock') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
          <AlertTriangle className="h-3 w-3" />
          {t('stock.reasonDuplicateInStock', { defaultValue: 'متوفر حالياً بالمخزون' })}
        </span>
      );
    }
    if (reason === 'batch_duplicate' || reason === 'duplicate') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
          <AlertTriangle className="h-3 w-3" />
          {t('stock.reasonBatchDuplicate', { defaultValue: 'مكرر في الدفعة' })}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/30 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
        <XCircle className="h-3 w-3" />
        {t(`stock.reason_${reason}`, { defaultValue: t('trade.invalid', { count: 1 }) })}
      </span>
    );
  };

  // Combined item list
  const combinedItems = useMemo(() => {
    const list: Array<{
      type: 'imported' | 'rejected';
      line: number;
      code: string;
      masked: string;
      cost?: string;
      reason?: string;
      canRestore?: boolean;
    }> = [];

    if (!isReverted) {
      for (const item of importedList) {
        list.push({
          type: 'imported',
          line: item.line,
          code: item.code || item.masked || '',
          masked: item.masked || item.code || '',
          cost: item.cost,
        });
      }
    }

    for (const item of rejectedList) {
      list.push({
        type: 'rejected',
        line: item.line,
        code: item.code,
        masked: item.masked,
        reason: item.reason,
        canRestore: item.canRestore,
      });
    }

    return list;
  }, [importedList, rejectedList, isReverted]);

  const filteredItems = useMemo(() => {
    return combinedItems.filter((item) => {
      if (activeTab === 'imported' && item.type !== 'imported') return false;
      if (activeTab === 'restorable' && !item.canRestore) return false;
      if (activeTab === 'rejected' && item.type !== 'rejected') return false;

      if (search.trim()) {
        const query = search.trim().toLowerCase();
        return (
          item.code.toLowerCase().includes(query) ||
          item.masked.toLowerCase().includes(query) ||
          String(item.line).includes(query)
        );
      }
      return true;
    });
  }, [combinedItems, activeTab, search]);

  return (
    <div className="space-y-6">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border/60 bg-gradient-to-r from-slate-900/90 via-slate-800/80 to-slate-900/90 p-4 shadow-xl backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            onClick={onClose}
            className="flex items-center gap-2 border-border/80 bg-slate-800/80 text-foreground hover:bg-slate-700"
          >
            <ArrowBack className="h-4 w-4" />
            <span>{t('stock.backToStock', { defaultValue: 'العودة للمخزون' })}</span>
          </Button>
          <div>
            <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-400" />
              {t('stock.importSummaryTitle', { defaultValue: 'تقرير نتيجة الاستيراد' })}
            </h2>
            {productName ? <p className="text-xs text-slate-400 mt-0.5">{productName}</p> : null}
          </div>
        </div>

        {/* Global Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {data.batchId && importedList.length > 0 && !isReverted ? (
            <Button
              variant="danger"
              onClick={() => setRevertModalOpen(true)}
              className="flex items-center gap-2 border-rose-500/30 bg-rose-950/60 text-rose-200 hover:bg-rose-900/80 shadow-lg shadow-rose-950/50"
            >
              <Trash2 className="h-4 w-4" />
              <span>{t('stock.revertBatch', { defaultValue: 'تراجع عن الاستيراد' })}</span>
            </Button>
          ) : null}

          {restorableCount > 0 && !isRestored ? (
            <Button
              onClick={() => setRestoreModalOpen(true)}
              className="flex items-center gap-2 border-cyan-500/40 bg-gradient-to-r from-cyan-600 to-blue-600 text-white hover:from-cyan-500 hover:to-blue-500 shadow-lg shadow-cyan-900/40 font-semibold"
            >
              <RotateCcw className="h-4 w-4" />
              <span>
                {t('stock.restoreRemoved', { defaultValue: 'إعادة إضافة الأكواد المسحوبة' })} (
                {restorableCount})
              </span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* Summary Stat Cards - 2 in grid in mobile view! */}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <div className="stat-card border-slate-700/60 bg-gradient-to-br from-slate-900/80 to-slate-800/80">
          <div className="flex items-center justify-between">
            <span className="stat-card-title text-slate-300">
              {t('trade.total', { defaultValue: 'إجمالي المعالجة' })}
            </span>
            <InventoryCrate3D className="w-6 h-6 sm:w-8 sm:h-8 opacity-90" />
          </div>
          <div className="stat-card-value text-white mt-1">{totalCount}</div>
          <p className="stat-card-sub text-slate-400">
            {t('trade.lines', { defaultValue: 'عدد الأكواد المدخلة' })}
          </p>
        </div>

        <div className="stat-card stat-card-emerald border-emerald-500/40 bg-gradient-to-br from-emerald-950/40 to-slate-900/80">
          <div className="flex items-center justify-between">
            <span className="stat-card-title text-emerald-300">
              {t('trade.importedCards', { defaultValue: 'تم الاستيراد بنجاح' })}
            </span>
            <CheckCircle2 className="w-6 h-6 sm:w-8 sm:h-8 text-emerald-400" />
          </div>
          <div className="stat-card-value text-emerald-400 mt-1">{isReverted ? 0 : data.valid}</div>
          <p className="stat-card-sub text-emerald-300/70">
            {isReverted
              ? t('stock.reverted', { defaultValue: 'تم التراجع عن الدفعة' })
              : t('stock.readyInStock', { defaultValue: 'مضافة للمخزون المتوفر' })}
          </p>
        </div>

        <div className="stat-card stat-card-cyan border-cyan-500/40 bg-gradient-to-br from-cyan-950/40 to-slate-900/80">
          <div className="flex items-center justify-between">
            <span className="stat-card-title text-cyan-300">
              {t('stock.filterRestorable', { defaultValue: 'مسحوبة يمكن استعادتها' })}
            </span>
            <RotateCcw className="w-6 h-6 sm:w-8 sm:h-8 text-cyan-400" />
          </div>
          <div className="stat-card-value text-cyan-400 mt-1">
            {isRestored ? 0 : restorableCount}
          </div>
          <p className="stat-card-sub text-cyan-300/70">
            {isRestored
              ? t('stock.restoredDone', { defaultValue: 'تمت إعادتها للمخزون' })
              : t('stock.previouslyRemoved', { defaultValue: 'سُحبت سابقاً ولم تُبع' })}
          </p>
        </div>

        <div className="stat-card stat-card-rose border-rose-500/40 bg-gradient-to-br from-rose-950/40 to-slate-900/80">
          <div className="flex items-center justify-between">
            <span className="stat-card-title text-rose-300">
              {t('stock.filterRejected', { defaultValue: 'مرفوضة / مكررة' })}
            </span>
            <AlertTriangle className="w-6 h-6 sm:w-8 sm:h-8 text-rose-400" />
          </div>
          <div className="stat-card-value text-rose-400 mt-1">
            {data.duplicates - restorableCount + data.invalid}
          </div>
          <p className="stat-card-sub text-rose-300/70">
            {t('stock.duplicatesOrInvalid', { defaultValue: 'مباعة أو مكررة بالمخزون' })}
          </p>
        </div>
      </div>

      {/* Filter Tabs and Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto p-1 rounded-xl bg-slate-900/80 border border-border/60">
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'all'
                ? 'bg-blue-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {t('stock.filterAll', { defaultValue: 'الكل' })} ({combinedItems.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('imported')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'imported'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {t('stock.filterImported', { defaultValue: 'تم الاستيراد' })} (
            {isReverted ? 0 : importedList.length})
          </button>
          {restorableCount > 0 ? (
            <button
              type="button"
              onClick={() => setActiveTab('restorable')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'restorable'
                  ? 'bg-cyan-600 text-white shadow-md'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {t('stock.filterRestorable', { defaultValue: 'مسحوبة يمكن استعادتها' })} (
              {isRestored ? 0 : restorableCount})
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setActiveTab('rejected')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'rejected'
                ? 'bg-rose-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {t('stock.filterRejected', { defaultValue: 'مرفوضة / مكررة' })} ({rejectedList.length})
          </button>
        </div>

        {/* Search */}
        <div className="relative min-w-[240px]">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            className="field ps-9 pe-3 py-1.5 text-xs w-full bg-slate-900/80 border-border/70 rounded-xl"
            placeholder={t('stock.searchCodes', { defaultValue: 'بحث في الأكواد...' })}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Codes Table / Cards List */}
      <div className="rounded-2xl border border-border/70 bg-gradient-to-b from-slate-900/90 to-slate-950/90 overflow-hidden shadow-2xl backdrop-blur-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-border/60 bg-slate-800/40 text-xs font-semibold text-slate-300">
              <tr>
                <th className="px-4 py-3 text-start w-16">#</th>
                <th className="px-4 py-3 text-start">
                  {t('trade.codes', { defaultValue: 'الكود' })}
                </th>
                <th className="px-4 py-3 text-start">
                  {t('trade.state', { defaultValue: 'الحالة / السبب' })}
                </th>
                <th className="px-4 py-3 text-start w-28">
                  {t('trade.price', { defaultValue: 'التكلفة' })}
                </th>
                <th className="px-4 py-3 text-end w-20">
                  {t('trade.copy', { defaultValue: 'نسخ' })}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40 font-mono text-xs">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    {t('trade.empty', { defaultValue: 'لا توجد أكواد مطابقة' })}
                  </td>
                </tr>
              ) : (
                filteredItems.map((item, idx) => (
                  <tr
                    key={`${item.type}-${item.line}-${idx}`}
                    className="hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="px-4 py-3 text-slate-400 font-sans font-medium">{item.line}</td>
                    <td className="px-4 py-3 font-semibold text-slate-100 select-all">
                      {item.code || item.masked}
                    </td>
                    <td className="px-4 py-3 font-sans">
                      {item.type === 'imported' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                          <Check className="h-3 w-3" />
                          {t('stock.importedSuccessfully')}
                        </span>
                      ) : (
                        getReasonBadge(item.reason, item.canRestore)
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-300 font-sans">
                      {item.cost ? `${item.cost} USD` : '-'}
                    </td>
                    <td className="px-4 py-3 text-end font-sans">
                      <button
                        type="button"
                        onClick={() => copyToClipboard(item.code || item.masked)}
                        className="inline-flex items-center justify-center p-1.5 rounded-lg border border-border/60 bg-slate-800/60 hover:bg-slate-700 text-slate-300 transition-colors"
                        title={t('trade.copy')}
                      >
                        {copiedCode === (item.code || item.masked) ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirmation Modal: Revert Batch */}
      <Modal
        open={revertModalOpen}
        onOpenChange={setRevertModalOpen}
        title={t('stock.revertBatchConfirmTitle', { defaultValue: 'تأكيد التراجع عن الاستيراد' })}
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-sm">
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-rose-400" />
            <p>
              {t('stock.revertBatchConfirmDesc', {
                defaultValue:
                  'هل أنت متأكد من رغبتك في حذف جميع الأكواد التي تم استيرادها في هذه الدفعة وتراجع المعاملة المالية المرتبطة بها؟ لن تتمكن من التراجع إذا بيعت أي بطاقة منها.',
              })}
            </p>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              disabled={isReverting}
              onClick={() => setRevertModalOpen(false)}
            >
              {t('common.cancel', { defaultValue: 'إلغاء' })}
            </Button>
            <Button
              variant="danger"
              disabled={isReverting}
              onClick={() => void handleRevertBatch()}
            >
              {isReverting ? t('common.loading') : t('stock.revertBatch')}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirmation Modal: Restore Removed Cards */}
      <Modal
        open={restoreModalOpen}
        onOpenChange={setRestoreModalOpen}
        title={t('stock.restoreRemovedConfirmTitle', {
          defaultValue: 'تأكيد إضافة الأكواد المسحوبة',
        })}
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-300 text-sm">
            <RotateCcw className="h-5 w-5 shrink-0 mt-0.5 text-cyan-400" />
            <p>
              {t('stock.restoreRemovedConfirmDesc', {
                count: restorableCount,
                defaultValue: `تم العثور على ${restorableCount} كود تم سحبه سابقاً ولم يتم بيعه. هل تريد إعادة تفعيلها وإضافتها للمخزون المتوفر الآن؟`,
              })}
            </p>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              disabled={isRestoring}
              onClick={() => setRestoreModalOpen(false)}
            >
              {t('common.cancel', { defaultValue: 'إلغاء' })}
            </Button>
            <Button
              disabled={isRestoring}
              onClick={() => void handleRestoreRemoved()}
              className="bg-cyan-600 hover:bg-cyan-500 text-white font-semibold"
            >
              {isRestoring ? t('common.loading') : t('stock.restoreRemoved')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
