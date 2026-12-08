import { sandboxSignature, verifiesSandboxSignature } from './sandbox-signature';

describe('PAY-014, PAY-015: signed sandbox deliveries', () => {
  const raw = Buffer.from('{ "test": true }');
  const secret = 'synthetic-unit-signing-secret';
  const now = 1803891600000;
  const signature =
    't=1803891600,v1=9fea397dd3e241e8ce0e96a92ee4ea99f7e717ce0b8dd03e80daa4364590a7e2';
  it('matches an independently computed timestamp and exact-byte vector', () => {
    expect(sandboxSignature(raw, now, secret)).toBe(signature);
    expect(verifiesSandboxSignature(raw, signature, now, secret)).toBe(true);
    expect(verifiesSandboxSignature(Buffer.from('{"test":true}'), signature, now, secret)).toBe(
      false,
    );
    expect(verifiesSandboxSignature(raw, signature.replace('1600', '1601'), now, secret)).toBe(
      false,
    );
  });
  it.each([
    [-301, false],
    [-300, true],
    [300, true],
    [301, false],
  ] as const)('checks clock skew of %i seconds', (seconds, expected) => {
    expect(verifiesSandboxSignature(raw, signature, now + seconds * 1000, secret)).toBe(expected);
  });
});
