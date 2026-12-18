import { randomUUID } from 'node:crypto';
import type { SelectQueryBuilder } from 'typeorm';
import { encodeCursor } from './cursor';
import {
  NEWEST,
  chooseOrder,
  newestFirst,
  orderedPage,
  toOrderedPage,
  type ListOrder,
} from './ordered-page';

interface Row {
  readonly id: string;
  readonly createdAt: Date;
  readonly arrivalDate: string;
}

const ARRIVAL: ListOrder<Row> = {
  name: 'arrival_asc',
  property: 'arrivalDate',
  direction: 'ASC',
  type: 'date',
  valueOf: (row) => row.arrivalDate,
};
const ORDERS = [newestFirst<Row>(), ARRIVAL];

/** Records what a page asks of its query builder. */
function recorder() {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder = new Proxy(
    {},
    {
      get:
        (_target, method: string) =>
        (...args: unknown[]) => {
          calls.push([method, ...args]);
          return builder;
        },
    },
  ) as SelectQueryBuilder<Row>;
  return { builder, calls };
}

const rows = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    createdAt: new Date(Date.UTC(2027, 0, 1, 0, index)),
    arrivalDate: `2027-01-${String(10 + index).padStart(2, '0')}`,
  }));

const forged = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('chooseOrder', () => {
  it('takes the first order when none is asked for, and the one named otherwise', () => {
    expect(chooseOrder(undefined, ORDERS).name).toBe(NEWEST);
    expect(chooseOrder('arrival_asc', ORDERS)).toBe(ARRIVAL);
  });

  it('throws for an order the list does not offer: validation should have refused it', () => {
    expect(() => chooseOrder('cheapest', ORDERS)).toThrow();
  });
});

describe('an ordered page', () => {
  it('pages by the order, with the id breaking ties, after the cursor', () => {
    const page = toOrderedPage(rows(3), { limit: 2 }, ARRIVAL, (row) => row.id);
    expect(page.items).toHaveLength(2);
    const { builder, calls } = recorder();
    orderedPage(builder, 'booking', ARRIVAL, { limit: 2, cursor: page.pageInfo.nextCursor! });
    expect(calls).toEqual([
      [
        'andWhere',
        '(booking.arrivalDate, booking.id) > (CAST(:pmtpCursorValue AS date), CAST(:pmtpCursorId AS uuid))',
        { pmtpCursorValue: '2027-01-11', pmtpCursorId: expect.any(String) },
      ],
      ['orderBy', 'booking.arrivalDate', 'ASC'],
      ['addOrderBy', 'booking.id', 'ASC'],
      ['limit', 3],
    ]);
  });

  it('issues no cursor on the last page', () => {
    const page = toOrderedPage(rows(2), { limit: 2 }, ARRIVAL, (row) => row.id);
    expect(page.pageInfo).toMatchObject({ hasNextPage: false, nextCursor: null });
  });

  it('keeps the cursor newest-first lists have always issued', () => {
    const [first, second] = rows(2);
    const page = toOrderedPage(
      [second!, first!],
      { limit: 1 },
      newestFirst<Row>(),
      (row) => row.id,
    );
    expect(page.pageInfo.nextCursor).toBe(encodeCursor({ at: second!.createdAt, id: second!.id }));
  });

  it.each([
    ['from another order', forged({ o: 'arrival_desc', v: '2027-01-10', i: randomUUID() })],
    ['from the newest-first order', encodeCursor({ at: new Date(), id: randomUUID() })],
    [
      'naming a date that does not exist',
      forged({ o: 'arrival_asc', v: '2027-02-30', i: randomUUID() }),
    ],
    ['carrying SQL', forged({ o: 'arrival_asc', v: "2027-01-10'; --", i: randomUUID() })],
    ['with an id that is not one', forged({ o: 'arrival_asc', v: '2027-01-10', i: 'x' })],
    ['that is not JSON', 'bm90IGpzb24'],
  ])('refuses a cursor %s before the query is touched', (_what, cursor) => {
    const { builder, calls } = recorder();
    expect(() => orderedPage(builder, 'booking', ARRIVAL, { cursor })).toThrow(
      expect.objectContaining({
        details: [expect.objectContaining({ field: 'cursor' })],
      }),
    );
    expect(calls).toEqual([]);
  });

  it('refuses an ordered cursor under the newest-first order', () => {
    const page = toOrderedPage(rows(2), { limit: 1 }, ARRIVAL, (row) => row.id);
    const { builder } = recorder();
    expect(() =>
      orderedPage(builder, 'booking', newestFirst<Row>(), { cursor: page.pageInfo.nextCursor! }),
    ).toThrow(expect.objectContaining({ details: [expect.objectContaining({ field: 'cursor' })] }));
  });
});
