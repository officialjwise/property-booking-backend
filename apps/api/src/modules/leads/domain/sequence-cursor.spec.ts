import { encodeCursor } from '@/common/pagination/cursor';
import { decodeSequenceCursor, encodeSequenceCursor } from './sequence-cursor';

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('the message cursor', () => {
  it('round-trips a sequence', () => {
    expect(decodeSequenceCursor(encodeSequenceCursor(42))).toBe(42);
  });

  it.each([
    ['another collection’s cursor', encodeCursor({ at: new Date(0), id: 'x' })],
    ['a fraction', encoded({ s: 1.5 })],
    ['zero', encoded({ s: 0 })],
    ['more than the column holds', encoded({ s: 2 ** 31 })],
    ['a string', encoded({ s: '1' })],
    ['noise', 'AAAA'],
  ])('refuses %s', (_name, cursor) => {
    expect(() => decodeSequenceCursor(cursor)).toThrow();
  });
});
