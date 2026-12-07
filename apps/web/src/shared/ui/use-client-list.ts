import { useMemo, useState } from 'react';

export function useClientList<T>(
  items: T[],
  textOf: (item: T) => string,
  sortFns: Record<string, (left: T, right: T) => number>,
  defaultSort: string,
) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(defaultSort);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = needle
      ? items.filter((item) => textOf(item).toLowerCase().includes(needle))
      : items;
    const sorter = sortFns[sort];
    return sorter ? [...matched].sort(sorter) : matched;
  }, [items, query, sort, sortFns, textOf]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const rows = filtered.slice((current - 1) * pageSize, current * pageSize);
  return {
    query,
    setQuery: (value: string) => {
      setQuery(value);
      setPage(1);
    },
    sort,
    setSort: (value: string) => {
      setSort(value);
      setPage(1);
    },
    page: current,
    setPage,
    pageSize,
    setPageSize: (value: number) => {
      setPageSize(value);
      setPage(1);
    },
    pages,
    total: filtered.length,
    rows,
  };
}
