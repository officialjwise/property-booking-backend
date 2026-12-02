/**
 * Cursor pagination.
 *
 * Offset pagination repeats and drops rows when the underlying set changes
 * between pages, which on a listing search happens constantly. Every collection
 * endpoint uses a cursor and a stable tiebreaker sort key.
 */

export const PAGINATION_DEFAULT_LIMIT = 20;
export const PAGINATION_MAX_LIMIT = 100;

export interface CursorPageQuery {
  /** Opaque. Pass back exactly what `pageInfo.nextCursor` returned. */
  readonly cursor?: string;
  /** 1 to 100. Defaults to 20. Values above the maximum are rejected, not clamped. */
  readonly limit?: number;
}

export interface PageInfo {
  readonly nextCursor: string | null;
  readonly hasNextPage: boolean;
  readonly limit: number;
}

export interface CursorPage<T> {
  readonly items: readonly T[];
  readonly pageInfo: PageInfo;
}

export function emptyPage<T>(limit: number = PAGINATION_DEFAULT_LIMIT): CursorPage<T> {
  return { items: [], pageInfo: { nextCursor: null, hasNextPage: false, limit } };
}

/** Sort direction, used by endpoints that expose an explicit ordering. */
export const SortDirection = { Asc: 'asc', Desc: 'desc' } as const;
export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];
