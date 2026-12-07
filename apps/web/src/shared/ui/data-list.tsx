import { ArrowUpDown, ChevronLeft, ChevronRight, Search, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './button';

function IconField({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="icon-field relative min-w-0 self-start">
      <Icon
        className="pointer-events-none absolute start-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      {children}
    </div>
  );
}

export function ListToolbar({
  query,
  onQuery,
  sort,
  onSort,
  sorts,
  extra,
}: {
  query: string;
  onQuery: (value: string) => void;
  sort: string;
  onSort: (value: string) => void;
  sorts: { id: string; label: string }[];
  extra?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="mb-3 grid w-full min-w-0 grid-cols-1 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <IconField icon={Search}>
        <input
          className="field"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder={t('common.search')}
          aria-label={t('common.search')}
        />
      </IconField>
      <IconField icon={ArrowUpDown}>
        <select
          className="field sm:w-48"
          value={sort}
          onChange={(event) => onSort(event.target.value)}
          aria-label={t('common.sort')}
        >
          {sorts.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </IconField>
      {extra ? <div className="min-w-0 self-start">{extra}</div> : null}
    </div>
  );
}

export function Pager({
  page,
  pages,
  total,
  onPage,
  pageSize,
  onPageSize,
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (page: number) => void;
  pageSize?: number;
  onPageSize?: (value: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 flex w-full min-w-0 flex-wrap items-center justify-between gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-muted-foreground">
          {t('common.pageStatus', { page, pages, total })}
        </span>
        {onPageSize && pageSize != null ? (
          <label className="flex items-center gap-2">
            {t('trade.perPage')}
            <input
              className="field w-20"
              inputMode="numeric"
              value={pageSize}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next) && next >= 1) onPageSize(Math.floor(next));
              }}
            />
          </label>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          {t('common.prev')}
        </Button>
        <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          {t('common.next')}
          <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
