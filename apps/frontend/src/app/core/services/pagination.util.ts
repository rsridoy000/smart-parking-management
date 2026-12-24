// List APIs return one bounded page plus the full total; pages load on demand, never all at once.
export interface PageResult<T> {
  items: T[];
  total?: number;
}

export const LIST_PAGE_SIZE = 100;

export async function fetchPage<T>(
  fetchPageFn: (limit: number, offset: number) => Promise<PageResult<T>>,
  offset = 0,
  pageSize = LIST_PAGE_SIZE,
): Promise<{ items: T[]; total: number; nextOffset: number; hasMore: boolean }> {
  const res = await fetchPageFn(pageSize, offset);
  const items = Array.isArray(res.items) ? res.items : [];
  const total = typeof res.total === 'number' ? res.total : offset + items.length;
  const nextOffset = offset + items.length;
  return { items, total, nextOffset, hasMore: items.length > 0 && nextOffset < total };
}
