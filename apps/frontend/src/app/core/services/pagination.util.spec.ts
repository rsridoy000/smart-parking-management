import { fetchPage } from './pagination.util';

describe('fetchPage', () => {
  it('loads only the requested page and reports whether more remain', async () => {
    const offsets: number[] = [];
    const all = [1, 2, 3, 4, 5];
    const result = await fetchPage<number>(async (limit, offset) => {
      offsets.push(offset);
      return { items: all.slice(offset, offset + limit), total: all.length };
    }, 0, 2);
    expect(result.items).toEqual([1, 2]);
    expect(result.total).toBe(5);
    expect(result.nextOffset).toBe(2);
    expect(result.hasMore).toBeTrue();
    expect(offsets).toEqual([0]);
  });

  it('reports no more pages on the last page', async () => {
    const result = await fetchPage<number>(async () => ({ items: [5], total: 5 }), 4, 2);
    expect(result.hasMore).toBeFalse();
    expect(result.nextOffset).toBe(5);
  });

  it('treats a missing total as a single complete page', async () => {
    const result = await fetchPage<number>(async () => ({ items: [7, 8] }));
    expect(result.total).toBe(2);
    expect(result.hasMore).toBeFalse();
  });
});
