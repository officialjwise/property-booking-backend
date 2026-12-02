import { randomBytes } from 'node:crypto';
import { SecretBox } from './secret-box';

/** ACC-026: TOTP secrets are encrypted at rest and bound to their row. */
describe('SecretBox', () => {
  const box = new SecretBox(Buffer.alloc(32, 1));
  const secret = randomBytes(20);

  it('round-trips a secret', () => {
    expect(box.open(box.seal(secret, 'factor:a'), 'factor:a')).toEqual(secret);
  });

  it('never seals the same secret the same way twice', () => {
    expect(box.seal(secret, 'factor:a')).not.toBe(box.seal(secret, 'factor:a'));
  });

  it('does not contain the secret in any encoding', () => {
    const sealed = box.seal(secret, 'factor:a');

    for (const encoding of ['hex', 'base64', 'base64url'] as const) {
      expect(sealed).not.toContain(secret.toString(encoding));
    }
  });

  it('refuses to open for another row, so a sealed secret cannot be moved', () => {
    expect(() => box.open(box.seal(secret, 'factor:a'), 'factor:b')).toThrow();
  });

  it('refuses a tampered ciphertext or a value sealed under another key', () => {
    const sealed = box.seal(secret, 'factor:a');
    const parts = sealed.split('.');
    const flipped = Buffer.from(parts[3] ?? '', 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    parts[3] = flipped.toString('base64url');

    expect(() => box.open(parts.join('.'), 'factor:a')).toThrow();
    expect(() => new SecretBox(Buffer.alloc(32, 2)).open(sealed, 'factor:a')).toThrow();
    expect(() => box.open('v0.garbage', 'factor:a')).toThrow();
  });

  it('needs a 256-bit key', () => {
    expect(() => new SecretBox(Buffer.alloc(16))).toThrow(RangeError);
  });
});
