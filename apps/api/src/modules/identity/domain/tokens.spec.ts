import { FixedClock } from '@/common/clock/clock';
import {
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_ISSUER,
  ONE_TIME_TOKEN_TTL_SECONDS,
  buildAccessTokenClaims,
  decodeRefreshToken,
  deriveOneTimeToken,
  digestOneTimeToken,
  encodeRefreshToken,
  readAccessTokenClaims,
} from './tokens';

const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '44444444-4444-4444-8444-444444444444';

describe('access token claims (ACC-018)', () => {
  it('carries exactly the identifying claims, with expiry from the injected clock', () => {
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    const claims = buildAccessTokenClaims({
      userId: USER,
      sessionId: SESSION,
      issuedAt: clock.now(),
      ttlSeconds: 900,
      sessionExpiresAt: new Date('2026-07-01T12:00:00.000Z'),
    });

    expect(claims).toEqual({
      iss: ACCESS_TOKEN_ISSUER,
      aud: ACCESS_TOKEN_AUDIENCE,
      typ: 'access',
      sub: USER,
      sid: SESSION,
      iat: 1_780_315_200,
      exp: 1_780_315_200 + 900,
    });
  });

  it('never outlives its session', () => {
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    const sessionEnds = new Date(clock.nowMs() + 120_000);

    const claims = buildAccessTokenClaims({
      userId: USER,
      sessionId: SESSION,
      issuedAt: clock.now(),
      ttlSeconds: 900,
      sessionExpiresAt: sessionEnds,
    });

    expect(claims.exp - claims.iat).toBe(120);
  });

  it('moves with the clock, so expiry is testable without waiting', () => {
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    const first = buildAccessTokenClaims({
      userId: USER,
      sessionId: SESSION,
      issuedAt: clock.now(),
      ttlSeconds: 900,
      sessionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    clock.advanceMinutes(15);
    const second = buildAccessTokenClaims({
      userId: USER,
      sessionId: SESSION,
      issuedAt: clock.now(),
      ttlSeconds: 900,
      sessionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
    });

    expect(second.iat).toBe(first.exp);
  });

  describe('reading verified claims', () => {
    const valid = { typ: 'access', sub: USER, sid: SESSION, iat: 100, exp: 1_000 };

    it('returns the subject, session and instants', () => {
      expect(readAccessTokenClaims(valid)).toEqual({
        userId: USER,
        sessionId: SESSION,
        issuedAt: new Date(100_000),
        expiresAt: new Date(1_000_000),
      });
    });

    it.each([
      ['a refresh-typed token', { ...valid, typ: 'refresh' }],
      ['a non-UUID subject', { ...valid, sub: 'admin' }],
      ['a missing session', { ...valid, sid: undefined }],
      ['an expiry before issue', { ...valid, exp: 50 }],
      ['a string issue time', { ...valid, iat: '100' }],
      ['a non-object', 'token'],
    ])('rejects %s', (_label, payload) => {
      expect(readAccessTokenClaims(payload)).toBeNull();
    });
  });
});

describe('refresh tokens (ACC-019, ACC-020)', () => {
  const key = Buffer.alloc(32, 1);

  it('round-trips the session and generation', () => {
    const token = encodeRefreshToken(key, { sessionId: SESSION, generation: 41 });

    expect(token).toMatch(/^[A-Za-z0-9_-]{71}$/);
    expect(decodeRefreshToken(key, token)).toEqual({ sessionId: SESSION, generation: 41 });
  });

  it('differs for every generation, so a used token is recognisable as old', () => {
    const tokens = new Set(
      [0, 1, 2, 3].map((generation) => encodeRefreshToken(key, { sessionId: SESSION, generation })),
    );
    expect(tokens.size).toBe(4);
  });

  it('refuses a token signed with another key', () => {
    const forged = encodeRefreshToken(Buffer.alloc(32, 2), { sessionId: SESSION, generation: 0 });

    expect(decodeRefreshToken(key, forged)).toBeNull();
  });

  it('refuses a token with any bit changed', () => {
    const token = encodeRefreshToken(key, { sessionId: SESSION, generation: 3 });
    const bytes = Buffer.from(token, 'base64url');

    for (const index of [0, 5, 18, 20, 30, 52]) {
      const tampered = Buffer.from(bytes);
      tampered[index] = (tampered[index] ?? 0) ^ 0x01;
      expect(decodeRefreshToken(key, tampered.toString('base64url'))).toBeNull();
    }
  });

  it('refuses a raised generation, which would otherwise mint a future token', () => {
    const token = encodeRefreshToken(key, { sessionId: SESSION, generation: 3 });
    const bytes = Buffer.from(token, 'base64url');
    bytes.writeUInt32BE(4, 17);

    expect(decodeRefreshToken(key, bytes.toString('base64url'))).toBeNull();
  });

  it.each(['', 'not-a-token', 'a'.repeat(71), 'a'.repeat(200)])('returns null for %j', (token) => {
    expect(decodeRefreshToken(key, token)).toBeNull();
  });

  it('refuses a non-canonical encoding of a valid token', () => {
    const token = encodeRefreshToken(key, { sessionId: SESSION, generation: 0 });

    expect(decodeRefreshToken(key, `${token}=`)).toBeNull();
  });
});

describe('one-time tokens (ACC-006)', () => {
  const key = Buffer.alloc(32, 3);
  const tokenId = '66666666-6666-4666-8666-666666666666';

  it('is derived from the row id, so the email handler can rebuild it', () => {
    expect(deriveOneTimeToken(key, 'email_verification', tokenId)).toBe(
      deriveOneTimeToken(key, 'email_verification', tokenId),
    );
  });

  it('differs by purpose, so a reset token cannot verify an email', () => {
    expect(deriveOneTimeToken(key, 'email_verification', tokenId)).not.toBe(
      deriveOneTimeToken(key, 'password_reset', tokenId),
    );
  });

  it('is stored as a digest that is not the token', () => {
    const token = deriveOneTimeToken(key, 'password_reset', tokenId);

    expect(digestOneTimeToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(digestOneTimeToken(token)).not.toContain(token);
  });

  it('never lives longer than fifteen minutes', () => {
    for (const seconds of Object.values(ONE_TIME_TOKEN_TTL_SECONDS)) {
      expect(seconds).toBeLessThanOrEqual(15 * 60);
    }
  });
});
