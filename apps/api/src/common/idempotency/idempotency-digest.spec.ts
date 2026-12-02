import { canonicalDigest } from './idempotency.service';

/**
 * The digest decides whether a retry is "the same request". Getting this wrong
 * in either direction is bad: too strict and an honest retry is rejected as a
 * conflict, too loose and a different request replays someone else's result.
 */
describe('idempotency request digest', () => {
  it('is stable for the same body', () => {
    const body = { unitId: 'u-1', nights: 3 };

    expect(canonicalDigest(body)).toBe(canonicalDigest(body));
  });

  it('ignores key order, because JSON object key order is not meaningful', () => {
    expect(canonicalDigest({ a: 1, b: 2 })).toBe(canonicalDigest({ b: 2, a: 1 }));
    expect(canonicalDigest({ outer: { x: 1, y: 2 } })).toBe(
      canonicalDigest({ outer: { y: 2, x: 1 } }),
    );
  });

  it('respects array order, because array order is meaningful', () => {
    expect(canonicalDigest({ guests: ['a', 'b'] })).not.toBe(
      canonicalDigest({ guests: ['b', 'a'] }),
    );
  });

  it('changes when a value changes', () => {
    expect(canonicalDigest({ amountMinor: 45_000 })).not.toBe(
      canonicalDigest({ amountMinor: 45_001 }),
    );
  });

  it('distinguishes a missing key from a null one', () => {
    expect(canonicalDigest({ note: null })).not.toBe(canonicalDigest({}));
  });

  it('treats an explicitly undefined value as absent, matching JSON transport', () => {
    expect(canonicalDigest({ a: 1, b: undefined })).toBe(canonicalDigest({ a: 1 }));
  });

  it('handles an empty body and a null body without throwing', () => {
    expect(canonicalDigest(undefined)).toEqual(expect.any(String));
    expect(canonicalDigest(null)).toEqual(expect.any(String));
    expect(canonicalDigest({})).toEqual(expect.any(String));
  });

  it('does not confuse the string "1" with the number 1', () => {
    expect(canonicalDigest({ n: 1 })).not.toBe(canonicalDigest({ n: '1' }));
  });

  it('returns a hex sha-256', () => {
    expect(canonicalDigest({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});
