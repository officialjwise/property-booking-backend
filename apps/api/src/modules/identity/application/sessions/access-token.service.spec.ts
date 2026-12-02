import { createHmac } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { FixedClock } from '@/common/clock/clock';
import { buildAppConfig } from '@/config/app-config';
import { parseEnv } from '@/config/env.schema';
import { buildAccessTokenClaims } from '../../domain/tokens';
import { AccessTokenService } from './access-token.service';

/** ACC-018. Signing, verification and expiry, against an injected clock. */
describe('access tokens', () => {
  const USER = '11111111-1111-4111-8111-111111111111';
  const SESSION = '44444444-4444-4444-8444-444444444444';
  const config = buildAppConfig(
    parseEnv({
      DATABASE_URL: 'postgresql://unused@localhost/unused',
      JWT_ACCESS_SECRET: 'unit-access-secret-at-least-32-characters',
      JWT_REFRESH_SECRET: 'unit-refresh-secret-at-least-32-characters',
      MFA_ENCRYPTION_KEY: 'unit-mfa-encryption-key-at-least-32-characters',
    }),
  );

  let clock: FixedClock;
  let service: AccessTokenService;

  beforeEach(() => {
    clock = new FixedClock('2026-06-01T12:00:00.000Z');
    service = new AccessTokenService(new JwtService({}), config, clock);
  });

  const issue = () =>
    service.sign(
      buildAccessTokenClaims({
        userId: USER,
        sessionId: SESSION,
        issuedAt: clock.now(),
        ttlSeconds: 900,
        sessionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
      }),
    );

  it('verifies a token it signed', () => {
    expect(service.verify(issue())).toEqual({
      userId: USER,
      sessionId: SESSION,
      issuedAt: new Date('2026-06-01T12:00:00.000Z'),
      expiresAt: new Date('2026-06-01T12:15:00.000Z'),
    });
  });

  it('accepts it right up to expiry and reports TOKEN_EXPIRED after', () => {
    const token = issue();

    clock.advanceSeconds(899);
    expect(() => service.verify(token)).not.toThrow();

    clock.advanceSeconds(1);
    expect(() => service.verify(token)).toThrow(
      expect.objectContaining({ code: ErrorCode.TOKEN_EXPIRED }),
    );
  });

  it('refuses a token signed with another secret', () => {
    const other = new AccessTokenService(
      new JwtService({}),
      { ...config, auth: { ...config.auth, accessSecret: 'x'.repeat(40) } },
      clock,
    );
    const forged = other.sign(
      buildAccessTokenClaims({
        userId: USER,
        sessionId: SESSION,
        issuedAt: clock.now(),
        ttlSeconds: 900,
        sessionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
      }),
    );

    expect(() => service.verify(forged)).toThrow(
      expect.objectContaining({ code: ErrorCode.UNAUTHENTICATED }),
    );
  });

  it('refuses an unsigned token claiming alg none', () => {
    const [, payload] = issue().split('.');
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');

    expect(() => service.verify(`${header}.${payload}.`)).toThrow(
      expect.objectContaining({ code: ErrorCode.UNAUTHENTICATED }),
    );
  });

  it('refuses a correctly signed token meant for another audience', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: 'pmtp',
        aud: 'someone-else',
        typ: 'access',
        sub: USER,
        sid: SESSION,
        iat: 1_780_315_200,
        exp: 1_780_316_100,
      }),
    ).toString('base64url');
    const signature = createHmac('sha256', config.auth.accessSecret)
      .update(`${header}.${body}`)
      .digest('base64url');

    expect(() => service.verify(`${header}.${body}.${signature}`)).toThrow(
      expect.objectContaining({ code: ErrorCode.UNAUTHENTICATED }),
    );
  });
});
