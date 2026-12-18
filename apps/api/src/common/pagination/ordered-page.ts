import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { invalidCursor, keysetPage, pageLimit, toCursorPage } from './cursor';

/** The order every list has by default, and the only one before sorting existed. */
export const NEWEST = 'newest';

/**
 * One way to order a list: a `NOT NULL` property, a direction, and how a
 * cursor carries the property's value. The row id breaks ties, so the order
 * is total and a page boundary never repeats or drops a row.
 */
export interface ListOrder<Row> {
  /** The `sort` value that asks for it. A cursor remembers it, and is refused under another. */
  readonly name: string;
  readonly property: string;
  readonly direction: 'ASC' | 'DESC';
  /** How Postgres reads the value back from the cursor. */
  readonly type: 'date' | 'timestamptz' | 'text';
  readonly valueOf: (row: Row) => string;
}

/** Newest first, by `createdAt`: the cursor is the one every list has always issued. */
export function newestFirst<Row extends { readonly createdAt: Date }>(): ListOrder<Row> {
  return {
    name: NEWEST,
    property: 'createdAt',
    direction: 'DESC',
    type: 'timestamptz',
    valueOf: (row) => row.createdAt.toISOString(),
  };
}

/** The order a `sort` names, from those a list offers; the first is the default. */
export function chooseOrder<Row>(
  sort: string | undefined,
  offered: readonly ListOrder<Row>[],
): ListOrder<Row> {
  const chosen = sort === undefined ? offered[0] : offered.find((order) => order.name === sort);
  if (chosen === undefined) {
    throw new Error(`No list order named ${sort ?? '(default)'}`);
  }
  return chosen;
}

/**
 * Applies the order and the cursor to a query builder, fetching one row more
 * than the page so `toOrderedPage` can tell whether another follows. Adds its
 * condition with `andWhere`, so a tenant-scoped builder keeps its scope.
 */
export function orderedPage<T extends ObjectLiteral>(
  builder: SelectQueryBuilder<T>,
  alias: string,
  order: ListOrder<T>,
  query: CursorPageQuery,
): SelectQueryBuilder<T> {
  if (order.name === NEWEST) {
    return keysetPage(builder, alias, order.property, query, order.direction);
  }
  if (query.cursor !== undefined) {
    const position = decodeOrderedCursor(query.cursor, order);
    const after = order.direction === 'DESC' ? '<' : '>';
    builder.andWhere(
      `(${alias}.${order.property}, ${alias}.id) ${after} ` +
        `(CAST(:pmtpCursorValue AS ${order.type}), CAST(:pmtpCursorId AS uuid))`,
      { pmtpCursorValue: position.value, pmtpCursorId: position.id },
    );
  }
  return builder
    .orderBy(`${alias}.${order.property}`, order.direction)
    .addOrderBy(`${alias}.id`, order.direction)
    .limit(pageLimit(query) + 1);
}

/** Builds the page from rows fetched by `orderedPage`, with a cursor in the same order. */
export function toOrderedPage<Row extends { readonly id: string }, Item>(
  rows: readonly Row[],
  query: CursorPageQuery,
  order: ListOrder<Row>,
  present: (row: Row) => Item,
): CursorPage<Item> {
  const limit = pageLimit(query);
  if (order.name === NEWEST) {
    return toCursorPage(
      rows,
      limit,
      (row) => ({ at: new Date(order.valueOf(row)), id: row.id }),
      present,
    );
  }
  const page = toCursorPage(rows, limit, () => ({ at: new Date(0), id: '' }), present);
  const last = rows[Math.min(rows.length, limit) - 1];
  return {
    items: page.items,
    pageInfo: {
      ...page.pageInfo,
      nextCursor:
        page.pageInfo.hasNextPage && last !== undefined
          ? encodeOrderedCursor(order.name, order.valueOf(last), last.id)
          : null,
    },
  };
}

function encodeOrderedCursor(name: string, value: string, id: string): string {
  return Buffer.from(JSON.stringify({ o: name, v: value, i: id })).toString('base64url');
}

/**
 * `VALIDATION_FAILED` for anything that is not a cursor this API issued for
 * this order. The value is checked against the order's type here, so a
 * tampered cursor never reaches the database as a cast that fails.
 */
function decodeOrderedCursor<Row>(
  cursor: string,
  order: ListOrder<Row>,
): { value: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const { o, v, i } = parsed as { o?: unknown; v?: unknown; i?: unknown };
      if (
        o === order.name &&
        typeof v === 'string' &&
        typeof i === 'string' &&
        UUID.test(i) &&
        VALID[order.type](v)
      ) {
        return { value: v, id: i };
      }
    }
  } catch {
    // fall through to the uniform rejection
  }
  throw invalidCursor();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID: Record<ListOrder<unknown>['type'], (value: string) => boolean> = {
  date: (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(`${value}T00:00:00Z`).toISOString().startsWith(value),
  timestamptz: (value) => value.length <= 40 && !Number.isNaN(Date.parse(value)),
  text: (value) => value.length <= 1_000 && !value.includes('\u0000'),
};
