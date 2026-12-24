// Shared list paging: one bounded page per request, with the full total beside it.
export interface PageQuery {
  limit: number;
  offset: number;
}

export function parsePageQuery(
  limitInput?: string,
  offsetInput?: string,
  defaultLimit = 100,
  maxLimit = 500,
): PageQuery {
  const limit = Math.min(
    maxLimit,
    Math.max(1, Math.floor(Number(limitInput)) || defaultLimit),
  );
  const offset = Math.max(0, Math.floor(Number(offsetInput)) || 0);
  return { limit, offset };
}
