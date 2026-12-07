import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  orderEditInputSchema,
  type OrderEditInput,
  type OrderEditPreview,
  type OrderEditStateDto,
} from '../../contract/order-edit';
import { ApiClientError, api } from '../../shared/api/client';
import { formatAmount } from '../../shared/lib/format';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { Button } from '../../shared/ui/button';
import { Modal } from '../../shared/ui/modal';
import { errorText, notifySuccess } from '../../shared/ui/notify';
import { ListSkeleton } from '../../shared/ui/states';
import { createEditDraft, submitOrderEdit } from './order-edit-form';
import { OrderEditFields } from './OrderEditFields';

export function OrderEditModal({
  orderId,
  open,
  onOpenChange,
}: {
  orderId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const state = useQuery({
    queryKey: ['order-edit', orderId],
    queryFn: () => api<OrderEditStateDto>(`/orders/${orderId}/edit-state`),
    enabled: open,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={t('orderEdit.title')}>
      {state.isLoading || (!state.data && state.isFetching) ? (
        <ListSkeleton rows={3} />
      ) : state.isError ? (
        <p role="alert">{errorText(state.error)}</p>
      ) : state.data ? (
        <OrderEditForm
          key={state.data.expectedStateToken}
          state={state.data}
          refreshing={state.isFetching}
          refresh={() => state.refetch()}
          close={() => onOpenChange(false)}
        />
      ) : null}
    </Modal>
  );
}
export function OrderEditForm({
  state,
  refreshing,
  refresh,
  close,
}: {
  state: OrderEditStateDto;
  refreshing: boolean;
  refresh: () => Promise<unknown>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => createEditDraft(state, null));
  const [metadata] = useState(() => ({
    operationId: crypto.randomUUID(),
    date: new Date().toISOString(),
  }));
  const [error, setError] = useState<string | null>(null);
  const parsed = useMemo(
    () =>
      orderEditInputSchema.safeParse({
        ...metadata,
        expectedStateToken: state.expectedStateToken,
        totalSellPrice: draft.totalSellPrice,
        lineCosts: Object.entries(draft.lineCosts).map(([lineId, nativeTotal]) => ({
          lineId,
          nativeTotal,
        })),
        // Task 7 §7: only one-off entries that actually differ from the
        // loaded state are sent (an unchanged entry is not an edit).
        oneOffLines: state.lines
          .filter((line) => line.isOneOff)
          .flatMap((line) => {
            const entry = draft.oneOffLines[line.id];
            if (!entry) return [];
            const codes = entry.codes
              .split(/\r?\n/)
              .map((code) => code.trim())
              .filter(Boolean);
            const seededCost = line.nativeUnitCostSnapshot
              ? formatAmount(line.nativeUnitCostSnapshot)
              : '';
            const seededSell = line.sellUnitUsdSnapshot
              ? formatAmount(line.sellUnitUsdSnapshot)
              : '';
            const diff: Record<string, unknown> = { lineId: line.id };
            if (entry.name.trim() !== (line.productName ?? '')) diff.name = entry.name.trim();
            if (Number(entry.quantity) !== line.quantity)
              diff.quantity = Number(entry.quantity);
            if (line.source === 'External' && entry.nativeUnitCost !== seededCost)
              diff.nativeUnitCost = entry.nativeUnitCost;
            if (entry.sellUnitUsd !== seededSell) diff.sellUnitUsd = entry.sellUnitUsd;
            if (codes.length > 0) diff.codes = codes;
            return Object.keys(diff).length > 1 ? [diff] : [];
          }),
        paidDifference: draft.paidDifference,
        refundConfirmed: draft.refundConfirmed,
        customerName: draft.customerName,
      }),
    [draft, metadata, state],
  );
  const preview = useQuery({
    queryKey: ['order-edit-preview', state.id, parsed.success ? parsed.data : null],
    enabled: parsed.success,
    queryFn: () =>
      api<OrderEditPreview>(`/orders/${state.id}/edit-preview`, {
        method: 'POST',
        body: parsed.success ? parsed.data : null,
      }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const save = useMutation({
    mutationFn: async () => {
      if (!parsed.success) throw Error('Invalid input');
      const input: OrderEditInput = {
        ...parsed.data,
        operationId: crypto.randomUUID(),
        date: new Date().toISOString(),
      };
      return submitOrderEdit(window.sessionStorage, state.ownerId, state.id, input, (command) =>
        api<OrderEditPreview & { id: string }>(`/orders/${state.id}/edit`, {
          method: 'POST',
          body: command,
        }),
      );
    },
    onSuccess: async (result) => {
      notifySuccess(t('orderEdit.saved'));
      // Refresh the draft from the saved values before closing: a total-only
      // edit is redistributed across the lines server-side, so the saved
      // unit sell price (saved total / quantity) can differ from the
      // pre-save draft — e.g. total 10 -> 12 saved 12 while the field still
      // showed 10. Rebuild the draft from the refetched edit state; if that
      // is unavailable, patch the fields from the save result itself.
      const fresh = (await refresh().catch(() => null)) as {
        data?: OrderEditStateDto;
      } | null;
      if (fresh?.data) {
        setDraft(createEditDraft(fresh.data, null));
      } else if (result?.oneOffChanges?.length) {
        setDraft((current) => {
          const oneOffLines = { ...current.oneOffLines };
          for (const change of result.oneOffChanges) {
            const entry = oneOffLines[change.lineId];
            if (entry && change.sellUnitUsd !== null)
              oneOffLines[change.lineId] = {
                ...entry,
                sellUnitUsd: formatAmount(change.sellUnitUsd),
              };
          }
          return { ...current, oneOffLines };
        });
      }
      close();
      await invalidateFinancialQueries();
    },
    onError: async (cause) => {
      setError(errorText(cause));
      if (cause instanceof ApiClientError && cause.status === 409) await refresh();
    },
  });
  const editable =
    state.accountingVersion === 2 && ['Completed', 'PartiallyPaid'].includes(state.status);
  const allowed =
    parsed.success &&
    !!preview.data?.changed &&
    !preview.data.needsCustomer &&
    (!preview.data.needsRefundConfirmation || draft.refundConfirmed) &&
    !preview.isFetching &&
    editable;
  return (
    <div className="grid gap-4">
      {!editable ? <p role="alert">{t('orderEdit.notEditable')}</p> : null}
      <OrderEditFields
        state={state}
        draft={draft}
        onChange={(next) => {
          setDraft(next);
          setError(null);
        }}
        preview={preview.data}
        locked={save.isPending || !editable}
      />
      {preview.isFetching ? <p role="status">{t('orderEdit.previewing')}</p> : null}
      {preview.isError ? (
        <p role="alert" className="text-destructive">
          {errorText(preview.error)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!allowed || save.isPending || refreshing} onClick={() => save.mutate()}>
          {t('common.save')}
        </Button>
        <Button variant="secondary" disabled={save.isPending} onClick={() => void refresh()}>
          {t('common.refresh')}
        </Button>
        <Button variant="secondary" onClick={close}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
