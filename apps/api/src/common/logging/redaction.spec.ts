import { REDACTION_PATHS, SENSITIVE_KEY_LIST } from './redaction';

describe('log redaction', () => {
  it('covers every category the specification classifies as sensitive', () => {
    const keys = new Set(SENSITIVE_KEY_LIST);

    // Credentials and tokens
    for (const key of ['password', 'token', 'refreshToken', 'authorization', 'privateKey']) {
      expect(keys.has(key)).toBe(true);
    }
    // One-time and recovery values
    for (const key of [
      'otp',
      'recoveryCode',
      'mfaSecret',
      'totpSecret',
      'challengeToken',
      'otpauthUri',
    ]) {
      expect(keys.has(key)).toBe(true);
    }
    // Payment instruments
    for (const key of ['cardNumber', 'cvv', 'iban', 'accountNumber']) {
      expect(keys.has(key)).toBe(true);
    }
    // Verification evidence
    for (const key of ['idNumber', 'passportNumber', 'evidence', 'dateOfBirth']) {
      expect(keys.has(key)).toBe(true);
    }
    // Precise location. TRK-030 and NFR-036.
    for (const key of ['latitude', 'longitude', 'coordinates', 'accuracyMetres']) {
      expect(keys.has(key)).toBe(true);
    }
    // Personal contact and message content
    for (const key of ['email', 'phone', 'messageBody']) {
      expect(keys.has(key)).toBe(true);
    }
  });

  it('redacts each key in the containers a payload actually arrives in', () => {
    expect(REDACTION_PATHS).toContain('password');
    expect(REDACTION_PATHS).toContain('req.body.password');
    expect(REDACTION_PATHS).toContain('res.body.token');
    expect(REDACTION_PATHS).toContain('context.latitude');
  });

  it('redacts inside arrays of objects', () => {
    // `req.body.guests[*].email` reaches the logger as a wildcard segment.
    expect(REDACTION_PATHS).toContain('req.body.*.email');
    expect(REDACTION_PATHS).toContain('payload.*.cardNumber');
  });

  it('covers the hyphenated header spellings, which the key list alone misses', () => {
    expect(REDACTION_PATHS).toContain('req.headers.authorization');
    expect(REDACTION_PATHS).toContain('req.headers.set-cookie');
    expect(REDACTION_PATHS).toContain('req.headers.x-webhook-signature');
    expect(REDACTION_PATHS).toContain('req.headers.idempotency-key');
  });

  it('produces no duplicate paths, which pino rejects', () => {
    expect(new Set(REDACTION_PATHS).size).toBe(REDACTION_PATHS.length);
  });

  it('produces a non-trivial list', () => {
    expect(REDACTION_PATHS.length).toBeGreaterThan(100);
  });
});
