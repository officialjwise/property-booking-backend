import { ListingIntent, SearchSort } from '@officialjwise/property-booking-contracts';
import { criteriaFrom } from './search-criteria';
import { cursorKey, decodeSearchCursor, encodeSearchCursor, isKeyText } from './search-cursor';

/** SEA-018, SEA-019, SEA-029: a cursor carries its position exactly, signed, for its own query only. */
describe('search cursor', () => {
  const key = cursorKey('test-refresh-secret-at-least-32-characters-diff');
  const criteria = criteriaFrom({ intent: ListingIntent.Sale, q: 'garden' });
  const position = {
    values: ['0.0607927', '450', '2026-12-03 10:15:00.123456+00'],
    id: '0b6f3c2e-6a0e-4c8b-9a51-1f9b2b7f1a10',
    depth: 40,
  };
  const casts = ['real', 'integer', 'timestamptz'] as const;
  const cursor = encodeSearchCursor(key, criteria, position);

  it('round-trips a position and its depth exactly', () => {
    expect(decodeSearchCursor(key, cursor, criteria, casts)).toEqual(position);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('refuses a cursor from another query, or another order', () => {
    const other = criteriaFrom({ intent: ListingIntent.Sale, q: 'garden', minBedrooms: 2 });
    expect(() => decodeSearchCursor(key, cursor, other, casts)).toThrow(
      'The request failed validation.',
    );
    const reordered = criteriaFrom({
      intent: ListingIntent.Sale,
      q: 'garden',
      sort: SearchSort.Newest,
    });
    expect(() => decodeSearchCursor(key, cursor, reordered, casts)).toThrow();
  });

  it('refuses a cursor whose depth or position was changed, or that another key signed', () => {
    const body = cursor.slice(0, -22);
    const mac = cursor.slice(-22);
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    const rewound = Buffer.from(JSON.stringify({ ...parsed, n: 0 })).toString('base64url');
    expect(() => decodeSearchCursor(key, `${rewound}${mac}`, criteria, casts)).toThrow();
    expect(() =>
      decodeSearchCursor(
        cursorKey('another-secret-entirely-of-32-characters'),
        cursor,
        criteria,
        casts,
      ),
    ).toThrow();
    expect(() => decodeSearchCursor(key, 'not-a-cursor', criteria, casts)).toThrow();
    expect(() => decodeSearchCursor(key, mac, criteria, casts)).toThrow();
  });

  it('refuses a signed cursor whose values would not cast, as a validation failure', () => {
    const forged = encodeSearchCursor(key, criteria, { ...position, values: ['x', '1', '2'] });
    expect(() => decodeSearchCursor(key, forged, criteria, casts)).toThrow();
  });

  it.each([
    ['1.5', 'real', true],
    ['1e39', 'real', false],
    ['-12.25e-3', 'float8', true],
    ['NaN', 'float8', false],
    ['123456789', 'integer', true],
    ['1234567890', 'integer', false],
    ['922337203685477580', 'bigint', true],
    ['2026-12-03 10:15:00+00', 'timestamptz', true],
    ['2026-12-03 10:15:00.5-05:30', 'timestamptz', true],
    ['2026-12-03T10:15:00Z', 'timestamptz', false],
    ['2026-13-03 10:15:00+00', 'timestamptz', false],
  ] as const)('reads %s as %s: %s', (text, cast, ok) => {
    expect(isKeyText(text, cast)).toBe(ok);
  });
});
