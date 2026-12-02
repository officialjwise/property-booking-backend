import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { decodeCursor, encodeCursor, toCursorPage } from './cursor';

describe('cursor pagination', () => {
  const position = { at: new Date('2026-06-01T12:00:00.123Z'), id: 'row-7' };

  it('round-trips a position through an opaque, URL-safe cursor', () => {
    const cursor = encodeCursor(position);

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toEqual(position);
  });

  it.each([
    '',
    'not-base64-json',
    Buffer.from('{"t":"never","i":"x"}').toString('base64url'),
    Buffer.from('[]').toString('base64url'),
  ])('rejects %j as a validation failure, not a server error', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
  });

  it('uses the extra row only to say there is another page', () => {
    const rows = [1, 2, 3].map((n) => ({ n, at: new Date(n * 1_000), id: `r${n}` }));

    const page = toCursorPage(
      rows,
      2,
      (row) => ({ at: row.at, id: row.id }),
      (row) => row.n,
    );

    expect(page.items).toEqual([1, 2]);
    expect(page.pageInfo.hasNextPage).toBe(true);
    expect(decodeCursor(page.pageInfo.nextCursor ?? '')).toEqual({ at: new Date(2_000), id: 'r2' });
  });

  it('reports the last page with no cursor', () => {
    const page = toCursorPage(
      [{ id: 'a' }],
      2,
      () => position,
      (row) => row.id,
    );

    expect(page).toEqual({
      items: ['a'],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 2 },
    });
  });
});
